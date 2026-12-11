import { cleanupProgress } from "../src/archive-progress";
/**
 * Archive teardown as a durable job (ENG-04).
 *
 * Two defects are under test, both from a review. The teardown collected stop
 * failures and then deleted the worktree anyway — files removed under a live
 * process. And it was a detached promise, so a daemon that died mid-teardown
 * left a worktree and attachment bytes that no row admitted to owning.
 *
 * So: a failing stage must STOP the sequence and leave the job behind, and a
 * job resumed from any stage must converge without destroying anything else.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { testRouteContext } from "./helpers/daemon-context";
import { CONFIG_PATH, type WispConfig } from "../src/config";
import { route } from "../src/daemon";
import { resumeArchiveCleanups } from "../src/archive-worker";
import { autopilotRow, setAutopilot, writeAutopilotCheckpoint } from "../src/autopilot/store";
import {
  ARCHIVE_STAGES,
  archiveCleanup,
  archiveTaskWithCleanup,
  clearArchiveCleanup,
  pendingArchiveCleanups,
  type ArchiveStage,
} from "../src/archive-jobs";
import {
  createTask,
  createTurn,
  finishTurn,
  freeSlot,
  getTask,
  newTaskId,
  setTaskFields,
  transition,
} from "../src/store";
import { processStartTime } from "../src/procid";
import { recordProcessGroup } from "../src/task-processes";
import { processGroupAlive, signalProcessGroup } from "../src/process-tree";
import { createWorktree, runSetup } from "../src/worktree";
import { HERMETIC_SHELL } from "./helpers/hermetic-shell";

const token = "archive-cleanup-token";

/**
 * Each case owns its own jobs. Without this, the fail-closed case leaves a
 * pending row and every later `resumeArchiveCleanups()` retries it — CI logged
 * the same git failure dozens of times during unrelated cases (a review's
 * note), which makes the suite's output lie about what is failing.
 */
afterEach(() => {
  for (const job of pendingArchiveCleanups()) clearArchiveCleanup(job.task_id);
});

function cfg(repos: WispConfig["repos"] = []): WispConfig {
  return {
    instanceId: "123e4567-e89b-42d3-a456-426614174000",
    port: 0,
    host: "127.0.0.1",
    token,
    webhooks: [],
    repos,
    stuckMinutes: 10,
    logMaxBytes: 5_000_000,
    setupTimeoutMinutes: 10,
    envAllowlist: {},
    harnessDefaults: {},
    terminalShell: HERMETIC_SHELL,
  };
}

function call(path: string, init?: RequestInit, repos: WispConfig["repos"] = []): Response | Promise<Response> {
  const url = new URL(`http://wisp.test${path}`);
  const headers = { authorization: `Bearer ${token}`, ...(init?.body ? { "content-type": "application/json" } : {}) };
  return route(new Request(url, { ...init, headers }), url, url.pathname, testRouteContext(cfg(repos), {}));
}

function sh(cmd: string[], cwd: string): string {
  const p = Bun.spawnSync({ cmd, cwd, stdout: "pipe", stderr: "pipe" });
  if (p.exitCode !== 0) throw new Error(`${cmd.join(" ")}: ${p.stderr.toString()}`);
  return p.stdout.toString().trim();
}

function makeRepo(): string {
  const repo = mkdtempSync(join(tmpdir(), "wisp-cleanup-repo-"));
  sh(["git", "init", "-q"], repo);
  writeFileSync(join(repo, "README.md"), "hi\n");
  sh(["git", "add", "."], repo);
  sh(["git", "-c", "user.email=t@t", "-c", "user.name=t", "commit", "-q", "-m", "init"], repo);
  return repo;
}

async function eventually(what: string, predicate: () => boolean, ms = 8_000): Promise<void> {
  const deadline = Date.now() + ms;
  while (!predicate()) {
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
    await Bun.sleep(50);
  }
}

interface Fixture {
  id: string;
  repo: string;
  worktree: string;
  branch: string;
  baseCommit: string;
  attachmentDir: string;
}

/**
 * A finished task on a healthy worktree, with attachment bytes on disk so the
 * LAST cleanup stage has something observable to do — which is how the
 * ordering assertions can tell "stopped early" from "did everything".
 */
async function finishedTask(repoPath?: string): Promise<Fixture> {
  const repo = makeRepo();
  const id = newTaskId();
  const wt = await createWorktree(repo, id, cfg());
  const task = createTask({
    id,
    title: "cleanup fixture",
    repo_path: repoPath ?? repo,
    harness: "fake",
    model: null,
    slot: freeSlot(),
  });
  setTaskFields(task.id, { worktree_path: wt.path, branch: wt.branch, base_commit: wt.base_commit });
  transition(task.id, "done", "wrapped up");
  // tasks/<id>/attachments — the tree removeTaskAttachments deletes
  const attachmentDir = join(process.env.WISP_HOME!, "tasks", id, "attachments");
  mkdirSync(attachmentDir, { recursive: true });
  writeFileSync(join(attachmentDir, "shot.png"), "not really a png");
  return { id, repo, worktree: wt.path, branch: wt.branch, baseCommit: wt.base_commit, attachmentDir };
}

describe("a successful archive owns its teardown and then lets go of it", () => {
  test("the job exists with the flip and is gone once cleanup finishes", async () => {
    const fixture = await finishedTask();

    const response = await call(`/api/tasks/${fixture.id}/archive`, { method: "POST", body: "{}" });
    expect(response.status).toBe(200);
    expect(getTask(fixture.id)!.archived).toBe(1);

    await eventually("the teardown to finish", () => archiveCleanup(fixture.id) === null);
    expect(existsSync(fixture.worktree)).toBe(false);
    expect(existsSync(fixture.attachmentDir)).toBe(true);
    // the branch is user work and is never part of teardown
    expect(sh(["git", "branch", "--list", fixture.branch], fixture.repo)).toContain(fixture.branch);
  }, 20_000);
});

describe("archive asks before it stops auto-merge or auto-fix", () => {
  const arm = (id: string) => {
    setAutopilot(id, { autoMerge: true, autoFix: true });
    writeAutopilotCheckpoint(autopilotRow(id)!, { pr: 7 }, new Date());
  };

  test("unsaved work is told first; the autopilot sentence is its own consent and waives nothing else", async () => {
    const fixture = await finishedTask();
    arm(fixture.id);
    writeFileSync(join(fixture.worktree, "wip.txt"), "unsaved\n");
    const dirty = await call(`/api/tasks/${fixture.id}/archive`, { method: "POST", body: JSON.stringify({ stopAutopilot: true }) });
    expect(dirty.status).toBe(409);
    expect(((await dirty.json()) as { error: string }).error).not.toContain("Auto-merge");
    sh(["rm", "wip.txt"], fixture.worktree);
    const asked = await call(`/api/tasks/${fixture.id}/archive`, { method: "POST", body: "{}" });
    expect(asked.status).toBe(409);
    expect(await asked.json()).toEqual({ error: "Auto-merge and auto-fix are on for PR #7 — archiving switches them off. Archive anyway to stop them, or force-archive." });
    expect(getTask(fixture.id)!.archived).toBe(0);
    const stopped = await call(`/api/tasks/${fixture.id}/archive`, { method: "POST", body: JSON.stringify({ stopAutopilot: true }) });
    expect(stopped.status).toBe(200);
    expect(getTask(fixture.id)!.archived).toBe(1);
    expect(autopilotRow(fixture.id)).toBeNull();
    await eventually("the teardown to finish", () => archiveCleanup(fixture.id) === null);
  }, 20_000);

  test("removing a project with its tasks is consent enough", async () => {
    const fixture = await finishedTask();
    arm(fixture.id);
    const repos = [{ path: fixture.repo, setupScript: "", archiveScript: "", copyFiles: [] }] as unknown as WispConfig["repos"];
    const removed = await call("/api/projects", { method: "DELETE", body: JSON.stringify({ path: fixture.repo, archiveTasks: true }) }, repos);
    expect(removed.status).toBe(200);
    expect(getTask(fixture.id)!.archived).toBe(1);
    await eventually("the teardown to finish", () => archiveCleanup(fixture.id) === null);
  }, 20_000);

  test("project changes made while a removal waits on git survive it", async () => {
    const fixture = await finishedTask();
    const [kept, added] = [makeRepo(), makeRepo()];
    // Hold the removal inside its git preflight until the other requests are
    // done: `git status` runs the fsmonitor hook and waits for it.
    const gate = join(fixture.repo, ".git", "release-status");
    const hook = join(fixture.repo, ".git", "slow-fsmonitor");
    writeFileSync(hook, `#!/bin/sh\nwhile [ ! -e '${gate}' ]; do sleep 0.02; done\nexit 1\n`, { mode: 0o755 });
    sh(["git", "config", "core.fsmonitor", hook], fixture.repo);
    const shared = cfg([fixture.repo, kept]);
    const send = (method: string, body: unknown) => {
      const url = new URL("http://wisp.test/api/projects");
      const headers = { authorization: `Bearer ${token}`, "content-type": "application/json" };
      return route(new Request(url, { method, headers, body: JSON.stringify(body) }), url, url.pathname, testRouteContext(shared, {}));
    };

    const removal = send("DELETE", { path: fixture.repo, archiveTasks: true });
    expect((await send("POST", { path: added })).status).toBe(201);
    expect((await send("DELETE", { path: kept })).status).toBe(200);
    writeFileSync(gate, "");
    expect((await removal).status).toBe(200);

    expect(shared.repos.map((entry) => (typeof entry === "string" ? entry : entry.path))).toEqual([added]);
    const persisted = (JSON.parse(readFileSync(CONFIG_PATH, "utf8")) as { repos: unknown[] }).repos;
    expect(persisted).toEqual(shared.repos);
    await eventually("the teardown to finish", () => archiveCleanup(fixture.id) === null);
  }, 20_000);
});

describe("resumed deletion checks older background groups", () => {
  test.each(["remove-worktree", "remove-attachments"] as const)("%s preserves files while an older turn has background work", async (stage) => {
    const fixture = await finishedTask();
    const child = Bun.spawn({ cmd: ["sh", "-c", "sleep 30"], cwd: fixture.worktree,
      stdout: "ignore", stderr: "ignore", detached: true });
    try {
      const older = createTurn(fixture.id, 1, "older background", child.pid, "/dev/null", processStartTime(child.pid));
      recordProcessGroup(older);
      finishTurn(older, "done", 0, "older result");
      const latest = createTurn(fixture.id, 2, "newer work", null, "/dev/null");
      finishTurn(latest, "done", 0, "newer result");
      archiveTaskWithCleanup(fixture.id, null, {
        task_id: fixture.id, stage, force: true, stop_turn: false, removable: true,
        repo_path: fixture.repo, worktree_path: fixture.worktree, branch: fixture.branch,
        archive_script: null, timeout_minutes: 5,
      });
      await resumeArchiveCleanups();
      expect(archiveCleanup(fixture.id)?.last_error).toContain("Background work");
      expect(existsSync(fixture.worktree)).toBe(true);
      expect(existsSync(fixture.attachmentDir)).toBe(true);
      signalProcessGroup(child.pid, "SIGKILL");
      await child.exited;
      const retry = await call(`/api/tasks/${fixture.id}/cleanup`, { method: "POST", body: JSON.stringify({ action: "retry", revision: cleanupProgress(fixture.id)!.revision }) });
      expect(retry.status).toBe(202);
      await resumeArchiveCleanups();
      expect(archiveCleanup(fixture.id)).toBeNull();
      expect(existsSync(fixture.attachmentDir)).toBe(true);
    } finally {
      if (child.exitCode === null) { signalProcessGroup(child.pid, "SIGKILL"); await child.exited; }
    }
  }, 20_000);
});

describe("processes a setup script left running", () => {
  /** Setup that exits 0 but leaves a job in its group. The group id goes outside the worktree, which stays clean. */
  async function lingeringSetup(fixture: Fixture): Promise<number> {
    const pgidFile = join(mkdtempSync(join(tmpdir(), "wisp-setup-pgid-")), "pgid");
    const script = `echo $$ > ${pgidFile}; sleep 30 &`;
    // the login shell reads startup files from HOME: give it an empty one
    const home = mkdtempSync(join(tmpdir(), "wisp-setup-home-"));
    await runSetup(fixture.id, fixture.repo, fixture.worktree, { HOME: home }, cfg([{ path: fixture.repo, setupScript: script }]));
    return Number(readFileSync(pgidFile, "utf8"));
  }

  test("a normal archive keeps the worktree and says why", async () => {
    const fixture = await finishedTask();
    const pgid = await lingeringSetup(fixture);
    try {
      const response = await call(`/api/tasks/${fixture.id}/archive`, { method: "POST", body: "{}" });
      expect(response.status).toBe(200);
      await eventually("the cleanup to fail", () => Boolean(archiveCleanup(fixture.id)?.last_error));
      expect(archiveCleanup(fixture.id)?.last_error).toContain("setup script are still running");
      expect(existsSync(fixture.worktree)).toBe(true);
      expect(processGroupAlive(pgid)).toBe(true);
    } finally {
      signalProcessGroup(pgid, "SIGKILL");
    }
  }, 20_000);

  test("a force archive stops them and completes", async () => {
    const fixture = await finishedTask();
    const pgid = await lingeringSetup(fixture);
    try {
      const response = await call(`/api/tasks/${fixture.id}/archive`, { method: "POST", body: JSON.stringify({ force: true }) });
      expect(response.status).toBe(200);
      await eventually("the teardown to finish", () => archiveCleanup(fixture.id) === null);
      expect(processGroupAlive(pgid)).toBe(false);
      expect(existsSync(fixture.worktree)).toBe(false);
    } finally {
      signalProcessGroup(pgid, "SIGKILL");
    }
  }, 20_000);
});

describe("a failing stage stops the sequence", () => {
  /**
   * The review's fail-closed case, with a real failure rather than an
   * injected one: the task's `repo_path` is not a git repository, so
   * the removal cannot confirm the worktree is one of its own, and stops
   * before moving anything. Everything after that stage deletes
   * something, so nothing after it may run.
   */
  test("the worktree and the attachments are both kept, and the job says why", async () => {
    const notARepo = mkdtempSync(join(tmpdir(), "wisp-cleanup-not-a-repo-"));
    const fixture = await finishedTask(notARepo);

    const response = await call(`/api/tasks/${fixture.id}/archive`, { method: "POST", body: "{}" });
    expect(response.status).toBe(200); // the refusals all passed; this failure is later

    await eventually("the failure to be recorded", () => archiveCleanup(fixture.id)?.last_error !== null);
    const job = archiveCleanup(fixture.id)!;
    expect(job.stage).toBe("remove-worktree");
    expect(job.last_error).toContain("could not read the repository");
    expect(job.attempts).toBeGreaterThan(0);

    // Fail-closed: the files are still there, and the NEXT stage never ran.
    expect(existsSync(fixture.worktree)).toBe(true);
    expect(existsSync(fixture.attachmentDir)).toBe(true);
    expect(getTask(fixture.id)!.state_detail).toContain("Cleanup is incomplete and will be retried");
  }, 20_000);

  /**
   * The ORIGINAL defect, which the repo_path case only proves by proxy: the
   * stop failed and the deletion ran anyway. Here the stop itself fails — the
   * job says a turn must be killed, and the turn's row says it is running with
   * a pid nothing can signal — so `killTurnForArchive` throws and every
   * destructive stage after it must be skipped (a review's note).
   */
  test("a stop that fails keeps the worktree and the attachments", async () => {
    const fixture = await finishedTask();
    // A running turn whose pid cannot be signalled: force-archive will try to
    // kill it, fail, and must not proceed to the removals.
    const turnId = createTurn(fixture.id, 1, "unstoppable", 0x7fffffff, "/dev/null", null, null);
    transition(fixture.id, "running", "turn 1");

    archiveTaskWithCleanup(fixture.id, null, {
      task_id: fixture.id,
      stage: "stop-turn",
      force: true,
      stop_turn: true,
      removable: true,
      repo_path: fixture.repo,
      worktree_path: fixture.worktree,
      branch: fixture.branch,
      archive_script: null,
      timeout_minutes: 5,
    });

    // The turn can never finalize, so the stop waits out the kill grace
    // before giving up; nothing here needs the production 5 s of it.
    await resumeArchiveCleanups({ killGraceMs: 100 });

    const job = archiveCleanup(fixture.id);
    expect(job).not.toBeNull();
    expect(job!.stage).toBe("stop-turn");
    expect(job!.last_error).toContain("refusing to archive");
    // Fail-closed: nothing destructive ran behind the failed stop.
    expect(existsSync(fixture.worktree)).toBe(true);
    expect(existsSync(fixture.attachmentDir)).toBe(true);
    expect(getTask(fixture.id)!.state_detail).toContain("Cleanup is incomplete");

    finishTurn(turnId, "failed", null, null);
  }, 30_000);

  test("a retry after the cause is fixed converges and clears the job", async () => {
    const notARepo = mkdtempSync(join(tmpdir(), "wisp-cleanup-fixable-"));
    const fixture = await finishedTask(notARepo);
    await call(`/api/tasks/${fixture.id}/archive`, { method: "POST", body: "{}" });
    await eventually("the first failure", () => archiveCleanup(fixture.id)?.last_error !== null);

    // What an operator repairing this would do: point the job at the real repo.
    const job = archiveCleanup(fixture.id)!;
    archiveTaskWithCleanup(fixture.id, null, { ...job, repo_path: fixture.repo });
    await call(`/api/tasks/${fixture.id}/cleanup`, { method: "POST", body: JSON.stringify({ action: "retry", revision: cleanupProgress(fixture.id)!.revision }) });
    await resumeArchiveCleanups();

    expect(archiveCleanup(fixture.id)).toBeNull();
    expect(existsSync(fixture.worktree)).toBe(false);
    expect(existsSync(fixture.attachmentDir)).toBe(true);
    expect(getTask(fixture.id)!.state_detail).toContain("has now finished");
  }, 20_000);
});

describe("a job resumed after a crash converges from whatever stage it reached", () => {
  /**
   * One case per stage: the daemon is presumed to have died with the job
   * checkpointed there, and the resume has to finish the rest without needing
   * the stages before it.
   */
  for (const stage of ARCHIVE_STAGES) {
    test(`resuming at ${stage} finishes the teardown`, async () => {
      const fixture = await finishedTask();
      archiveTaskWithCleanup(fixture.id, null, {
        task_id: fixture.id,
        stage: stage as ArchiveStage,
        force: false,
        stop_turn: false,
        removable: true,
        repo_path: fixture.repo,
        worktree_path: fixture.worktree,
        branch: fixture.branch,
        archive_script: null,
        timeout_minutes: 5,
      });

      await resumeArchiveCleanups();

      expect(archiveCleanup(fixture.id)).toBeNull();
      // A resume starts AT its checkpoint, so a job already past the worktree
      // stage does not go back for it — the point is convergence to "no job
      // left", not repeating work a previous daemon finished.
      if (stage !== "remove-attachments") expect(existsSync(fixture.worktree)).toBe(false);
      // New archives keep task assets, including after a resumed cleanup
      expect(existsSync(fixture.attachmentDir)).toBe(true);
      expect(getTask(fixture.id)!.archived).toBe(1);
    }, 20_000);
  }

  test("a resumed job runs the archive hook the archive was configured with", async () => {
    const fixture = await finishedTask();
    const marker = join(mkdtempSync(join(tmpdir(), "wisp-cleanup-hook-")), "ran.txt");
    // The project is NOT in the config any more — it was removed after the
    // archive. The hook still has to run, because it is on the job.
    archiveTaskWithCleanup(fixture.id, null, {
      task_id: fixture.id,
      stage: "remove-worktree",
      force: false,
      stop_turn: false,
      removable: true,
      repo_path: fixture.repo,
      worktree_path: fixture.worktree,
      branch: fixture.branch,
      archive_script: `echo ran > ${marker}`,
      timeout_minutes: 5,
    });

    await resumeArchiveCleanups();

    expect(existsSync(marker)).toBe(true);
    expect(existsSync(fixture.worktree)).toBe(false);
    expect(archiveCleanup(fixture.id)).toBeNull();
  }, 20_000);

  test("a job with nothing left to remove settles instead of retrying forever", async () => {
    const fixture = await finishedTask();
    archiveTaskWithCleanup(fixture.id, null, {
      task_id: fixture.id,
      stage: "remove-attachments",
      force: false,
      stop_turn: false,
      removable: false,
      repo_path: fixture.repo,
      worktree_path: null,
      branch: null,
      archive_script: null,
      timeout_minutes: 5,
    });

    await resumeArchiveCleanups();
    expect(archiveCleanup(fixture.id)).toBeNull();
  }, 20_000);
});
