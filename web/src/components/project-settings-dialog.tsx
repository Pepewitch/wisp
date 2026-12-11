import { useEffect, useState, type Ref } from "react"
import { Dialog } from "@base-ui/react/dialog"

import { Button, Eyebrow, POPOVER_SURFACE } from "@/components/primitives"
import { VerificationFields, VerificationSection, type VerificationFieldsModel } from "@/components/project-verification"
import { useCopyPreview, useRemoveProject, useSaveProject } from "@/hooks/mutations"
import { useVerificationField } from "@/hooks/useVerificationField"
import { ApiError, failureReason } from "@/lib/api"
import type { ProjectReviewStart, RepoInfo } from "@/lib/types"
import { cn } from "@/lib/utils"

/** A section the dialog can open scrolled to: the sidebar's verification control opens it at Verification. */
export type ProjectSettingsSection = "verification"

/** Which project's settings are open, and the section they open at. */
export interface ProjectSettingsTarget {
  path: string
  section: ProjectSettingsSection | null
}

/**
 * Per-project settings: the two worktree hooks, the file-copy patterns, the
 * base new worktrees fork from, when auto-review starts and the verification
 * recipe it checks against (on a daemon that has them), and unregistering a
 * configured project.
 *
 * Everything here applies to WORKTREE tasks only, and the modal says so once
 * at the top rather than four times. A local task runs in the checkout the
 * user is already working in, so running a setup script over it (where
 * `pnpm install` and `rm -rf node_modules` live) would be destructive.
 *
 * Saving sends only what this modal owns. The API treats every field as a
 * patch, so the project's display name — which this modal does not edit — is
 * preserved rather than blanked.
 *
 * Remove from Wisp drops the config entry. Its confirmation can also archive
 * every active task, using the same safety checks as each task's Archive
 * action. A history-only repo has no entry to drop, so the footer explains why
 * the control is absent.
 */
export function ProjectSettingsDialog({
  project,
  activeTaskCount,
  section = null,
  onOpenChange,
}: {
  /** null closes the dialog; a repo opens it seeded from that repo's config */
  project: RepoInfo | null
  activeTaskCount: number
  /** open scrolled to this section */
  section?: ProjectSettingsSection | null
  onOpenChange: (open: boolean) => void
}) {
  return (
    <Dialog.Root open={project !== null} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Backdrop className="fixed inset-0 z-(--z-backdrop) bg-scrim" />
        <ProjectSettingsPopup
          project={project}
          activeTaskCount={activeTaskCount}
          section={section}
          onClose={() => onOpenChange(false)}
        />
      </Dialog.Portal>
    </Dialog.Root>
  )
}

/**
 * The popup is separate from the modal chrome so the gallery can reuse the
 * same form inside a static surface without invoking dialog focus behavior.
 */
export function ProjectSettingsPopup({
  project,
  activeTaskCount,
  section = null,
  onClose,
  className,
}: {
  project: RepoInfo | null
  activeTaskCount: number
  section?: ProjectSettingsSection | null
  onClose: () => void
  className?: string
}) {
  return (
    <Dialog.Popup
      className={cn(
        "fixed top-[8vh] left-1/2 z-(--z-modal) w-[min(720px,calc(100vw-3rem))] -translate-x-1/2",
        POPOVER_SURFACE,
        "max-h-[84vh] overflow-hidden rounded-xl shadow-modal outline-none",
        className,
      )}
    >
      {/* keyed on the path so switching projects never shows the last one's scripts */}
      {project && (
        <Form
          key={project.path}
          project={project}
          activeTaskCount={activeTaskCount}
          section={section}
          onClose={onClose}
          dialog
        />
      )}
    </Dialog.Popup>
  )
}

export function ProjectSettingsSpecimen({
  project,
  activeTaskCount = 0,
  verification,
}: {
  project: RepoInfo
  activeTaskCount?: number
  /** draw the Verification section from this model instead of the daemon's answer */
  verification?: VerificationFieldsModel
}) {
  return (
    <div className={cn(POPOVER_SURFACE, "w-full max-w-[720px] overflow-hidden rounded-xl")}>
      <Form project={project} activeTaskCount={activeTaskCount} onClose={() => {}} verification={verification} />
    </div>
  )
}

function Form({
  project,
  activeTaskCount,
  section = null,
  onClose,
  dialog = false,
  verification,
}: {
  project: RepoInfo
  activeTaskCount: number
  section?: ProjectSettingsSection | null
  onClose: () => void
  dialog?: boolean
  verification?: VerificationFieldsModel
}) {
  const [setupScript, setSetupScript] = useState(project.setupScript)
  const [archiveScript, setArchiveScript] = useState(project.archiveScript)
  const [copyText, setCopyText] = useState(project.copyFiles.join("\n"))
  const [baseBranch, setBaseBranch] = useState(project.baseBranch)
  const [reviewStart, setReviewStart] = useState<ProjectReviewStart>(project.reviewStart ?? "ready")
  const [confirmingRemove, setConfirmingRemove] = useState(false)
  const [archiveTasks, setArchiveTasks] = useState(activeTaskCount > 0)
  const field = useVerificationField(project, section, verification !== undefined)

  const saveProject = useSaveProject()
  const removeProject = useRemoveProject()
  const error = confirmingRemove
    ? removeProject.error
      ? failureReason(removeProject.error)
      : null
    : saveProject.error
      ? failureReason(saveProject.error)
      : null
  const label = project.name ?? "this project"

  const patterns = copyText
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line !== "")

  const save = () => {
    saveProject.mutate(
      { path: project.path, setupScript, archiveScript, copyFiles: patterns, baseBranch: baseBranch.trim(), ...field.patch, ...reviewStartPatch(project, reviewStart) },
      { onSuccess: onClose },
    )
  }

  return (
    <form
      onSubmit={(e) => {
        e.preventDefault()
        if (confirmingRemove) return
        save()
      }}
      className={cn("flex flex-col", dialog && "max-h-[84vh]")}
    >
      <div className="flex shrink-0 items-baseline gap-2.5 border-b border-border px-4 py-3">
        {dialog ? (
          <Dialog.Title className="text-[14.5px] font-semibold tracking-[-0.01em]">{project.name}</Dialog.Title>
        ) : (
          <h2 className="text-[14.5px] font-semibold tracking-[-0.01em]">{project.name}</h2>
        )}
        <span className="min-w-0 flex-1 truncate font-mono text-[10.5px] text-faint">{project.path}</span>
      </div>

      <div className="scroll-slim min-h-0 flex-1 overflow-y-auto px-4 py-3.5">
        <p className="text-[11.5px] leading-relaxed text-muted-foreground">
          These apply to <span className="text-foreground">worktree</span> tasks only. A local task works in this
          directory as it already is, so Wisp neither chooses a base for it nor sets it up.
        </p>

        <Section
          label="Setup script"
          hint="Runs in each new worktree, after the files below are copied in, in your login shell as your terminal would run it. A repo's own .wisp/setup.sh runs first."
        >
          <ScriptBox
            value={setupScript}
            onChange={setSetupScript}
            placeholder={"pnpm install\npnpm build"}
            aria-label="Setup script"
          />
        </Section>

        <Section label="Archive script" hint="Runs in the worktree just before archiving removes it.">
          <ScriptBox
            value={archiveScript}
            onChange={setArchiveScript}
            placeholder={'find . -name node_modules -type d -prune -exec rm -rf {} +'}
            aria-label="Archive script"
          />
        </Section>

        <Section
          label="Base branch"
          hint="Where each new worktree starts. Leave it empty unless this project merges somewhere other than its default branch — a plain branch name is read as the remote's (origin/develop), so it never forks from a stale local copy."
        >
          <BaseBranchField value={baseBranch} onChange={setBaseBranch} />
        </Section>

        <Section
          label="Files to copy"
          hint="Untracked files carried into each new worktree — the .env problem. One pattern per line; a pattern with no / matches at any depth."
        >
          <ScriptBox value={copyText} onChange={setCopyText} placeholder=".env*" aria-label="Files to copy" rows={3} />
          <CopyPreview path={project.path} patterns={patterns} />
        </Section>

        {project.reviewStart !== undefined && <ReviewStartSection value={reviewStart} onChange={setReviewStart} />}

        {field.show && (
          <Section
            label="Verification"
            hint="The recipe auto-review checks each PR against: how to launch the project and prove every area works. Kept in Wisp, never in the repo. A recipe task proposes a draft; you activate it."
            sectionRef={field.ref}
          >
            {verification ? (
              <VerificationFields {...verification} />
            ) : (
              <VerificationSection project={project} agent={field.verify} onAgentChange={field.setVerify} second={field.secondField} fallbacks={field.fallbackField} />
            )}
          </Section>
        )}
      </div>

      {error && <div className="shrink-0 px-4 pb-1 text-[11.5px] text-destructive">{error}</div>}

      <div className="flex shrink-0 items-center justify-end gap-2 border-t border-border px-4 py-2.5">
        {!confirmingRemove &&
          (project.configured ? (
            <Button
              type="button"
              size="lg"
              tone="destructive"
              className="mr-auto"
              onClick={() => setConfirmingRemove(true)}
            >
              Remove from Wisp
            </Button>
          ) : (
            <p className="mr-auto min-w-0 text-[11.5px] leading-relaxed text-muted-foreground">
              Not tracked by Wisp. This project remains visible because it has task history.
            </p>
          ))}
        {confirmingRemove && (
          <div className="mr-auto min-w-0 pr-3 text-[11.5px] leading-relaxed text-muted-foreground">
            {activeTaskCount > 0 ? (
              <>
                <label className="flex items-start gap-2 text-foreground">
                  <input
                    type="checkbox"
                    checked={archiveTasks}
                    onChange={(event) => setArchiveTasks(event.currentTarget.checked)}
                    className="mt-0.5 accent-primary"
                  />
                  <span>
                    Archive all {activeTaskCount} active{" "}
                    {activeTaskCount === 1 ? "task" : "tasks"}
                  </span>
                </label>
                <p className="mt-1">
                  {archiveTasks
                    ? "Runs normal archive cleanup and removes task worktrees. The project folder stays on disk."
                    : "Active tasks stay visible, so this project will remain in the Projects list."}
                </p>
              </>
            ) : (
              <p>This project has no active tasks, so it will disappear from Projects. Nothing on disk is deleted.</p>
            )}
          </div>
        )}
        {confirmingRemove ? (
          <>
            <Button
              type="button"
              size="lg"
              aria-label={`Keep ${label}`}
              onClick={() => {
                setConfirmingRemove(false)
                removeProject.reset()
              }}
            >
              Keep
            </Button>
            <Button
              type="button"
              size="lg"
              tone="destructive"
              aria-label={`Confirm remove ${label}`}
              disabled={removeProject.isPending}
              onClick={() =>
                removeProject.mutate(
                  { path: project.path, archiveTasks },
                  { onSuccess: onClose },
                )
              }
            >
              {removeProject.isPending ? "Removing…" : "Remove project"}
            </Button>
          </>
        ) : (
          <>
            <Button type="button" size="lg" onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" size="lg" tone="primary" disabled={saveProject.isPending}>
              {saveProject.isPending ? "Saving…" : "Save"}
            </Button>
          </>
        )}
      </div>
    </form>
  )
}

function Section({
  label,
  hint,
  children,
  sectionRef,
}: {
  label: string
  hint: string
  children: React.ReactNode
  /** a section the dialog can open at: focusable, so the jump is announced */
  sectionRef?: Ref<HTMLElement>
}) {
  return (
    <section
      ref={sectionRef}
      tabIndex={sectionRef ? -1 : undefined}
      aria-label={sectionRef ? label : undefined}
      className="mt-4 scroll-mt-3 border-t border-border pt-3.5 outline-none first-of-type:mt-3.5"
    >
      <Eyebrow>{label}</Eyebrow>
      <p className="mt-1 text-[11.5px] leading-relaxed text-muted-foreground">{hint}</p>
      <div className="mt-2">{children}</div>
    </section>
  )
}

/**
 * The base a new worktree forks from.
 *
 * Empty is the RIGHT answer for almost every project — Wisp resolves the
 * remote's default branch on its own — so the placeholder states what empty
 * does rather than leaving the field looking unfinished. Someone who fills
 * this in because a blank box felt like a gap has made their project worse,
 * and Reset is how they get back without having to know that the mechanism
 * is `origin/HEAD`.
 */
function BaseBranchField({ value, onChange }: { value: string; onChange: (value: string) => void }) {
  return (
    <div className="flex items-center gap-2">
      <input
        value={value}
        onChange={(event) => onChange(event.target.value)}
        spellCheck={false}
        placeholder="origin/HEAD — the remote's default branch"
        aria-label="Base branch"
        className={cn(
          "min-w-0 flex-1 rounded-md border border-input bg-surface px-2.5 py-1.5",
          "font-mono text-[11.5px] leading-[1.6] text-foreground placeholder:text-faint",
          "focus:border-accent-dim focus:ring-2 focus:ring-ring/15 focus:outline-none",
        )}
      />
      <Button
        type="button"
        onClick={() => onChange("")}
        disabled={value.trim() === ""}
        aria-label="Reset base branch to the Wisp default"
      >
        Reset
      </Button>
    </div>
  )
}

const REVIEW_START_LABEL: Record<ProjectReviewStart, string> = { ready: "When the PR is ready", checks: "After checks pass" }

/** Sent only when it changed. "ready" is the default, so choosing it clears the stored choice rather than pinning it. */
function reviewStartPatch(project: RepoInfo, value: ProjectReviewStart): { reviewStart?: ProjectReviewStart | null } {
  if (project.reviewStart === undefined || value === project.reviewStart) return {}
  return { reviewStart: value === "ready" ? null : value }
}

function ReviewStartSection({ value, onChange }: { value: ProjectReviewStart; onChange: (value: ProjectReviewStart) => void }) {
  return (
    <Section
      label="Auto-review starts"
      hint="When the PR is ready: once a head is out of draft and has settled for a couple of minutes, while CI runs. After checks pass: once its checks are green, with Review now to start sooner."
    >
      <div role="group" aria-label="Auto-review starts" className="flex max-w-sm rounded-md border border-input bg-surface p-0.5">
        {(["ready", "checks"] as const).map((choice) => (
          <button
            key={choice}
            type="button"
            aria-pressed={value === choice}
            onClick={() => onChange(choice)}
            className={cn(
              "flex-1 rounded-sm px-2 py-1 text-[12px] transition-colors",
              value === choice ? "bg-accent text-foreground" : "text-muted-foreground hover:text-foreground",
            )}
          >
            {REVIEW_START_LABEL[choice]}
          </button>
        ))}
      </div>
    </Section>
  )
}

function ScriptBox({
  value,
  onChange,
  placeholder,
  rows = 5,
  "aria-label": ariaLabel,
}: {
  value: string
  onChange: (value: string) => void
  placeholder: string
  rows?: number
  "aria-label": string
}) {
  return (
    <textarea
      value={value}
      onChange={(e) => onChange(e.target.value)}
      rows={rows}
      spellCheck={false}
      placeholder={placeholder}
      aria-label={ariaLabel}
      className={cn(
        "scroll-slim w-full resize-y rounded-md border border-input bg-surface px-2.5 py-2",
        "font-mono text-[11.5px] leading-[1.75] text-foreground placeholder:text-faint",
        "focus:border-accent-dim focus:ring-2 focus:ring-ring/15 focus:outline-none",
      )}
    />
  )
}

/**
 * What the patterns actually match, resolved by the daemon against the real
 * repo. A glob is only trustworthy once you have seen what it takes, and the
 * failure mode without this is silent: a worktree missing the one .env nobody
 * checked for.
 */
function CopyPreview({ path, patterns }: { path: string; patterns: string[] }) {
  const preview = useCopyPreview()
  const key = patterns.join("\n")

  useEffect(() => {
    if (patterns.length === 0) return
    // typing a glob produces many intermediate patterns that each match half
    // the repo; debounce so only the one they stopped on hits the daemon
    const timer = setTimeout(() => preview.mutate({ path, patterns }), 400)
    return () => clearTimeout(timer)
    // `key` stands in for the pattern list: a new array each render would loop
  }, [path, key]) // eslint-disable-line react-hooks/exhaustive-deps

  if (patterns.length === 0) return null

  // The answer on hand belongs to the patterns it was ASKED for. While the
  // debounce runs, that is the previous glob's file list — showing it reads as
  // "these are your matches" when they are the last ones'.
  const current = preview.variables?.path === path && preview.variables.patterns.join("\n") === key
  const checking = <p className="mt-1.5 text-[11px] text-faint">Checking…</p>
  if (!current || preview.isPending) return checking
  if (preview.error) {
    return (
      <p className="mt-1.5 text-[11px] text-destructive">
        {preview.error instanceof ApiError ? preview.error.message : "preview unavailable"}
      </p>
    )
  }
  const result = preview.data
  if (!result) return checking

  return (
    <div className="mt-1.5">
      <p className="text-[11px] text-muted-foreground">
        {result.files.length === 0
          ? "Nothing matches yet — no files would be copied."
          : `${result.files.length} file${result.files.length === 1 ? "" : "s"} will be copied`}
        {result.truncated && <span className="text-faint"> · capped, narrow the pattern</span>}
      </p>
      {result.files.length > 0 && (
        <div className="scroll-slim mt-1 max-h-28 overflow-y-auto rounded-md border border-border bg-surface px-2.5 py-1.5">
          {result.files.map((file) => (
            <div key={file} className="truncate font-mono text-[11px] text-fg-secondary">
              {file}
            </div>
          ))}
        </div>
      )}
    </div>
  )
}
