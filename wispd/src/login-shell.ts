import { existsSync } from "node:fs";
import { userInfo } from "node:os";
import { basename } from "node:path";

/**
 * Resolve the user's login shell without assuming the daemon was launched by
 * an interactive shell. A configured value is authoritative; otherwise the
 * account database is more reliable than a service manager's inherited
 * environment. `$SHELL` remains a compatibility fallback for environments
 * where account lookup is unavailable.
 */
export function resolveLoginShell(
  configured: string | undefined,
  account: string | null | undefined,
  inherited: string | undefined,
  platform: NodeJS.Platform = process.platform,
  exists: (path: string) => boolean = existsSync,
): string {
  if (configured !== undefined) return configured;
  if (account && exists(account)) return account;
  if (inherited && exists(inherited)) return inherited;
  return platform === "darwin" ? "/bin/zsh" : "/bin/bash";
}

/** The user's login shell: embedded terminals and the project setup script both run in it. */
export function loginShell(configured?: string): string {
  let account: string | null = null;
  try {
    account = userInfo().shell;
  } catch {
    // Some constrained runtimes cannot resolve the current uid. `$SHELL` and
    // the platform default remain useful, deterministic fallbacks.
  }
  return resolveLoginShell(configured, account, process.env.SHELL);
}

/** Shells that take `-l -i -c` and POSIX `set +m`; any other keeps the plain `bash -c`. */
const POSIX_FAMILY = new Set(["sh", "bash", "zsh", "dash", "ksh", "mksh", "ash", "yash"]);

/**
 * The project's configured setup script, run the way the user's own terminal
 * would run it: in their login shell, as an interactive login shell.
 *
 * A daemon under a service manager (launchd for `brew services`, systemd) has
 * none of what the user's shell startup files set up: no `nvm` (a shell
 * function defined in `~/.zshrc`), no exported registry tokens, no PATH
 * entries a version manager adds. A setup script is typed into Wisp the way
 * it would be typed into a terminal (`nvm use 22`, `corepack enable`,
 * `pnpm install`), and a bare `bash -c` turned each of those into "command
 * not found", or, worse, into a different tool found on the service PATH.
 * `-l` reads the login files and `-i` the interactive ones (`~/.zshrc`,
 * `~/.bashrc`), which is where those usually live.
 *
 * `set +m` comes first, on the script's own first line so error line numbers
 * stay the user's: an interactive bash turns job control on even with no
 * terminal (and `+m` on the command line loses to its startup), which put
 * each `cmd &` in a process group of its own, out of reach of the setup
 * timeout's kill and of archive's check for what setup left running.
 *
 * A shell outside the POSIX family (fish, nu) gets the old `bash -c`: the
 * script is not known to be valid there, and guessing would turn a working
 * setup into a failing one.
 *
 * Only the script typed into this machine's project settings runs here. A
 * repo's committed `.wisp/setup.sh` is the team's and keeps running under
 * `bash`, independent of one person's dotfiles.
 */
export function projectScriptArgv(script: string, shell: string): string[] {
  if (!POSIX_FAMILY.has(basename(shell))) return ["bash", "-c", script];
  return [shell, "-l", "-i", "-c", `set +m; ${script}`];
}
