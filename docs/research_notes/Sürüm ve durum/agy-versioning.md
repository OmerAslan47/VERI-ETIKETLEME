# Versioning, Review Status, and Interruption-Safe Saving (Research Notes)

Sources used: **10** (all official documentation or official source code).

## 1. Review Status Models in Labeling Tools

### CVAT
- Job workflow separates `stage` (`StageChoice`: `"annotation"`, `"validation"`, `"acceptance"`, default `"annotation"`) from `state` (`StateChoice`: `"new"`, `"in progress"`, `"completed"`, `"rejected"`, default `"new"`). — https://github.com/cvat-ai/cvat/blob/develop/cvat/apps/engine/models.py#L110-L135
- There is no `"accepted"` value in `StateChoice`; acceptance is represented as a `stage` (`"acceptance"`), while `"rejected"` is represented as a `state` (`"rejected"`). — https://github.com/cvat-ai/cvat/blob/develop/cvat/apps/engine/models.py#L110-L128

### Label Studio
- Tasks follow five states: `Initial` (`CREATED`), `Annotating` (`ANNOTATION_IN_PROGRESS`), `Needs Review` (`NEEDS_REVIEW`), `In Review` (`REVIEW_IN_PROGRESS`), and `Done` (`COMPLETED`). — https://docs.humansignal.com/guide/project_states
- Allowed task transitions: `CREATED` -> `ANNOTATION_IN_PROGRESS` (first annotation created); `ANNOTATION_IN_PROGRESS` -> `NEEDS_REVIEW` (annotations complete, review required) or `COMPLETED` (review not required); `NEEDS_REVIEW` -> `REVIEW_IN_PROGRESS` (first review started); `REVIEW_IN_PROGRESS` -> `COMPLETED` (all reviews done) or `ANNOTATION_IN_PROGRESS` (annotation rejected — returned to annotator or passed to another annotator). — https://docs.humansignal.com/guide/project_states
- Clicking a task's state in the Data Manager opens a history of its state changes. — https://docs.humansignal.com/guide/project_states
- Review decisions are recorded as explicit annotation history `action` values: `accepted`, `rejected`, `fixed_and_accepted`, and `deleted_review` (Enterprise feature). — https://api.labelstud.io/api-reference/api-reference/annotation-history/list

### SuperAnnotate
- Built-in system item statuses are `Not Started`, `In Progress`, `Quality Check`, `Returned`, `Skipped`, and `Completed`. — https://doc.superannotate.com/docs/workflow-create
- Provides two system workflows: `System Workflow (default)` and `System Workflow (direct completion)` (which allows `Annotators` to move items directly to `Completed`). — https://doc.superannotate.com/docs/workflow-create
- Supports custom workflows (up to 2,000 per team including system workflows) with custom statuses and role-based transitions; `Project Admin` and higher have access to all statuses and can transition between any statuses by default. — https://doc.superannotate.com/docs/workflow-create

### V7 Darwin
- The default workflow moves each file through four sequential stages (statuses): `Dataset` (freshly imported) -> `Annotate` -> `Review` (annotations adjusted, accepted, or rejected) -> `Complete` (ready for export or training). — https://docs.v7labs.com/docs/workflows-overview
- Transitions are defined by directed stage connectors; rejecting an annotation in `Review` sends the item back to `Annotate` (or another configured branch in custom workflows). — https://docs.v7labs.com/docs/workflows-overview

## 2. Version History and Snapshots

### Label Studio Annotation History
- Enterprise-only endpoint (`GET /api/annotation-history/`) and in-editor Annotation History panel log every lifecycle event on an annotation via a 10-value `action` enum: `prediction`, `propagated_annotation`, `imported`, `submitted`, `updated`, `skipped`, `accepted`, `rejected`, `fixed_and_accepted`, `deleted_review`. — https://api.labelstud.io/api-reference/api-reference/annotation-history/list
- Each history record captures the annotation payload (`result`) at that event plus `created_by`, `acting_role`, `created_at`, `started_at`, `lead_time`, `comment`, `annotation_id`, `task_id`, `project_id`, `review_id`, `draft_id`, `comment_id`, and `organization_id`. — https://api.labelstud.io/api-reference/api-reference/annotation-history/list

### DVC Content-Addressed Cache
- Stores tracked data in content-addressable storage under `.dvc/cache/files/md5/` using a 32-character hash (usually MD5) computed solely from file contents, so identical files under different names share one cached copy. — https://doc.dvc.org/user-guide/project-structure/internal-files
- Cache layout uses a single level of 2-character prefix directories: a file with hash `ec1d2935f811b77cc49b031b999cbf17` lives at `.dvc/cache/files/md5/ec/1d2935f811b77cc49b031b999cbf17`. — https://doc.dvc.org/user-guide/project-structure/internal-files
- Workspace paths link to cached objects (and `.dvc/cache` is added to `.gitignore`). — https://doc.dvc.org/user-guide/project-structure/internal-files
- Tracked directories cache each member file individually plus a `.dir` cache object (e.g., `.dvc/cache/files/md5/6f/db5336fce0dbfd669f83065f107551.dir`) holding a JSON array mapping each member's `md5` to its `relpath`. — https://doc.dvc.org/user-guide/project-structure/internal-files

### Git Object Storage and Snapshot Model
- Content-addressable key-value database under `.git/objects/`; each object is keyed by the 40-character SHA-1 of its header + content, stored under a 2-character directory and 38-character filename (e.g., `.git/objects/d6/70460b4b4aece5915caf5c68d12f560a9fe3e4`). — https://git-scm.com/book/en/v2/Git-Internals-Git-Objects
- Uses three core snapshot object types: `blob` (raw file content only, no filename), `tree` (directory listing mapping file mode, type `blob`/`tree`, SHA-1, and filename), and `commit` (points to one top-level snapshot `tree` SHA-1, zero or more `parent` commit SHA-1s, author/committer timestamps, and message). — https://git-scm.com/book/en/v2/Git-Internals-Git-Objects
- Restore reconstructs files from a snapshot by resolving the commit's `tree` hierarchy and extracting each referenced `blob` by SHA-1 to its recorded path (shown via `git cat-file -p <sha1> > <file>` and `git read-tree`). — https://git-scm.com/book/en/v2/Git-Internals-Git-Objects

## 3. Interruption-Safe Saving on Windows with Node

### Node / libuv Windows Primitives
- In libuv's Windows filesystem layer, `fs__rename` calls `MoveFileExW(req->file.pathw, req->fs.info.new_pathw, MOVEFILE_REPLACE_EXISTING)` — only `MOVEFILE_REPLACE_EXISTING` is passed (not `MOVEFILE_COPY_ALLOWED` and not `MOVEFILE_WRITE_THROUGH`). — https://github.com/libuv/libuv/blob/v1.x/src/win/fs.c#L2338-L2345
- Both `fs__fsync` and `fs__fdatasync` delegate to `fs__sync_impl`, which calls Win32 `FlushFileBuffers(uv__get_osfhandle(fd))`. — https://github.com/libuv/libuv/blob/v1.x/src/win/fs.c#L2348-L2370

### `write-file-atomic` Algorithm
- Serializes concurrent async writes to the same `path.resolve(filename)` using an in-memory per-path promise queue (`serializeActiveFile`). — https://github.com/npm/write-file-atomic/blob/main/lib/index.js#L50-L62
- Resolves symlinks via `fs.realpath` (falling back to `filename` if it does not exist yet) so the temporary file is created in the same directory as the real target. — https://github.com/npm/write-file-atomic/blob/main/lib/index.js#L93-L94
- Generates temp filename as `<truename>.<uint32>` using `sha1(__filename + process.pid + worker_threads.threadId + ++invocations).digest().readUInt32BE(0)`. — https://github.com/npm/write-file-atomic/blob/main/lib/index.js#L28-L38
- Copies `mode` and (only when `process.getuid` exists, i.e., POSIX — skipped on Windows) `uid`/`gid` from `fs.stat(truename)` when not passed in `options`. — https://github.com/npm/write-file-atomic/blob/main/lib/index.js#L96-L109
- Executes: register `signal-exit` handler (`unlinkSync(tmpfile)`) -> `fs.open(tmpfile, 'w', mode)` -> `fs.write` -> `fs.fsync(fd)` (default on, skipped only when `options.fsync === false`) -> `fs.close(fd)` -> optional `fs.chown` / `fs.chmod` (ignoring `ENOSYS`, and for non-root ignoring `EINVAL`/`EPERM`) -> `fs.rename(tmpfile, truename)` -> `finally` closes `fd` if open, removes exit handler, and unlinks leftover `tmpfile`. — https://github.com/npm/write-file-atomic/blob/main/lib/index.js#L111-L160

### VS Code Hot Exit / Backups
- VS Code remembers unsaved edits across shutdowns via `files.hotExit`: `"off"`, `"onExit"` (default; triggers when quitting or closing the last window and restores folderless windows on relaunch), or `"onExitAndWindowClose"` (also triggers when closing individual folder windows; paired with `window.restoreWindows: "all"`). — https://code.visualstudio.com/docs/editing/codebasics
- Backup copies of unsaved work are stored outside the workspace in OS user-data directories (`%APPDATA%\Code\Backups` on Windows, `$HOME/Library/Application Support/Code/Backups` on macOS, `$HOME/.config/Code/Backups` on Linux) so unsaved work remains recoverable if something goes wrong. — https://code.visualstudio.com/docs/editing/codebasics

## 4. Claims I Could Not Verify (Within the 10-Source Cap)

- **Edit-locking on approved/completed items** in CVAT, Label Studio, SuperAnnotate, and V7 Darwin (whether terminal approved states hard-block annotator edits or remain editable by reviewers/admins was not specified in the 10 cited pages/model files).
- **CVAT UI/API review actions** (exact side effects when a reviewer accepts or rejects a job in CVAT's UI beyond the `StageChoice` and `StateChoice` enums in `models.py`).
- **Supervisely and Roboflow review workflows** and **Roboflow dataset versions** (snapshot immutability and whether versions can be restored back into the editable dataset) — omitted to stay strictly within the 10-source cap.
- **`dvc diff` reporting** (added/modified/deleted/renamed semantics and JSON/hash flags) and **`dvc checkout` restore mechanics** — omitted to stay within the 10-source cap.
- **NTFS `MoveFileExW` atomicity guarantees and `FlushFileBuffers` directory-flush behavior on Windows** (whether same-volume `MoveFileExW(..., MOVEFILE_REPLACE_EXISTING)` is crash-atomic on NTFS without `MOVEFILE_WRITE_THROUGH`, and non-admin parent-directory flushing limitations) — Microsoft Win32 API pages were omitted to stay within the 10-source cap.
- **Zero-length file after power loss when data is not flushed before rename** — primarily documented in Linux ext4 delayed-allocation postmortems (e.g., LWN / kernel bugzilla) rather than an official NTFS spec; omitted to stay within the 10-source cap.
- **Node 24 JS-to-libuv binding** for `FileHandle.sync()` / `fs.fsync` (verified libuv's `fs__fsync`/`fs__fdatasync` -> `FlushFileBuffers`, not Node 24's JS wrapper).
- **VS Code internal backup file layout and debounce interval** (exact `<workspaceId>/<scheme>/<fileHash>` structure and ~1s debounce timer are not documented in `codebasics`).

## Sources (10)
1. https://github.com/cvat-ai/cvat/blob/develop/cvat/apps/engine/models.py
2. https://docs.humansignal.com/guide/project_states
3. https://api.labelstud.io/api-reference/api-reference/annotation-history/list
4. https://doc.superannotate.com/docs/workflow-create
5. https://docs.v7labs.com/docs/workflows-overview
6. https://doc.dvc.org/user-guide/project-structure/internal-files
7. https://git-scm.com/book/en/v2/Git-Internals-Git-Objects
8. https://github.com/libuv/libuv/blob/v1.x/src/win/fs.c
9. https://github.com/npm/write-file-atomic/blob/main/lib/index.js
10. https://code.visualstudio.com/docs/editing/codebasics
