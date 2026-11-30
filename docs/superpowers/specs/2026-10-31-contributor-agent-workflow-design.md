# Contributor agents: design

Status: designed with the owner on 2026-10-31. The contributor kit (follow-up changes 1 to 6) is in the
repository; the rest of the changes it needs are listed under "Follow-up changes" at the end. Values the owner did not rule on are marked **[default]**.

Today every change is built by the owner's own Claude Code sessions: a spec, a grill with the owner, a
plan, a build in a session worktree, then review by the coordinating session and a squash merge on the
owner's word. This design lets other people's AI agents take part in that work through GitHub issues and
pull requests.

## Why

Some people the owner knows have spare token limits on their AI coding tools and are willing to spend
them on this project. The owner wants a pool of ready tasks on GitHub. A person who wants to help starts
their agent, the agent takes a task, builds it and opens a pull request. The owner reviews it with their
own agent and merges it.

The person running the agent may know nothing about the project. Everything the agent needs has to be
in the repository and in the issue, and product questions go to the owner, not to that person.

## Goals, non-goals, anti-goals

Goals:

- An agent with no prior context can take a ready issue, build it to the project's rules and open a pull
  request the owner can review in one sitting.
- Questions and disagreements reach the owner and come back as recorded decisions.
- Nothing private leaves the owner's machine, and nothing a contributor sends can run with the owner's
  secrets or steer the owner's agents.
- The owner keeps the right to license the code under other terms (see "Licence and attribution").

Non-goals:

- Opening the project to anyone on GitHub. This design covers a circle of people the owner invites.
  Opening it up is a separate decision with its own document.
- Contributors designing features. Specs and plans come from the owner's sessions.
- Automation that needs GitHub Actions. CI is unavailable for now; everything here works without it.

Anti-goals, which would make this a failure even if pull requests get merged:

- A contributor's pull request runs code on the owner's machine outside a container.
- A decision lands in the repository that the owner never made.
- A private term reaches GitHub through an issue, a comment or a merged change.
- The owner spends more time chasing half-done pull requests than writing the code would have taken.

## Prior art

Policies of other public projects that shaped this design (read on 2026-10-31):

- An approved issue before a pull request: Ghostty's
  [CONTRIBUTING.md](https://github.com/ghostty-org/ghostty/blob/main/CONTRIBUTING.md) closes pull
  requests from contributors nobody vouched for and expects them to implement an accepted issue.
- Human accountability for agent output: the Linux kernel's
  [guidance on generated content](https://docs.kernel.org/process/generated-content.html), LLVM's
  [AI tool policy](https://llvm.org/docs/AIToolPolicy.html), Mastodon's
  [AI policy](https://github.com/mastodon/.github/blob/main/AI_POLICY.md).
- Beginner issues stay for people: LLVM, [matplotlib](https://matplotlib.org/stable/devel/contribute.html)
  and [Vapor](https://blog.vapor.codes/posts/vapors-ai-policy/) keep "good first issue" away from agents.
- Prompt injection through issue text: Invariant Labs'
  [toxic agent flow](https://invariantlabs.ai/blog/mcp-github-vulnerability), where a public issue makes
  an agent leak private data into a public pull request.
- Untrusted pull request code with secrets: the Nx
  [advisory](https://github.com/nrwl/nx/security/advisories/GHSA-cxm3-wv7p-598c) and GitHub Security Lab
  on [`pull_request_target`](https://securitylab.github.com/resources/github-actions-preventing-pwn-requests/).
- AI trailers and contributor agreements: Kubernetes forbids AI trailers because an AI cannot sign its
  CLA; the kernel, Node.js and Mastodon use `Assisted-by:`. This project keeps `Co-Authored-By`
  (ADR 0009) and settles the CLA question below.

## Who takes part

- The owner picks which tasks go public, answers questions, reviews and merges.
- The owner's sessions play three roles:
  - the *issue writer* drafts specs, plans and issue texts;
  - the *watcher* reads open issues and pull requests, brings questions to the owner and proposes label
    changes;
  - the *reviewer* reviews pull requests and runs their checks in a container.
- A contributor is a person the owner invited as a collaborator, with a signed CLA.
- The contributor's agent is Claude Code, Codex or any other tool, run by the contributor.

## When it starts

The owner's rule from 2026-10-25 was to build everything in sessions until the MVP (M1 to M3) and move
to GitHub issues after it. The owner moved that earlier: delegation starts now, with two or three small
tasks that are not on the critical path of M2 and M3. The process gets tested on cheap tasks, and its
mistakes do not hold the MVP up.

The first tasks avoid UI work **[default]**. ADR 0010 sends UI through the Better Design MCP, which a
contributor's agent may not have, and UI review needs rendered screens. A UI task can be delegated later
if its issue comes with mockups and the contributor's agent has the `better-design` skill and MCP.

## Issues

### What can become an issue

The owner decides which tasks go public and reads every issue text before it is posted. A task qualifies
when:

1. its spec and plan are files in `docs/superpowers/` and merged to `main`. For a small task, one file
   that holds both the design and the plan is enough;
2. it is one phase of a plan, or a whole plan that is no bigger than a phase. A phase is one agent
   session and one pull request the owner can review in one sitting. The camera light plan, with 5
   phases and 19 tasks, would be 5 issues;
3. it is not large. The owner does not delegate big tasks through issues;
4. nothing private is needed to understand or build it.

The issue body is not the spec. Issue bodies are not versioned or reviewed, so the spec and plan stay in
the repository, where the pull request can update them.

### Issue body

**[default]** An issue template for agent tasks, with these fields:

- **Goal**: one or two sentences, named by capability ("change your own password on the account page"),
  never by consumer.
- **Spec and plan**: links to the files and sections, for example
  `docs/superpowers/plans/done/2026-10-31-camera-light.md`, phase 2.
- **Checked against main at**: the commit on `main` at which the issue writer last checked the plan.
- **Acceptance criteria**: what must be true when the pull request is done, including the tests the plan
  names.
- **Scope**: the packages and paths the change may touch. Anything outside them needs a question first.
- **Blocked by**: the issues that must be merged first, if any.
- **Delegate hints**: the model tiers from the plan, unchanged (see "Model names in plans").

The issue writer runs every issue text through the private terms check before showing it to the owner
(see "What stays private").

### Language

Texts written for people on GitHub come in two languages: issues, and the owner's comments that answer
questions or record decisions. English comes first and is the version that counts. A Ukrainian
translation follows under a heading that marks it as a translation. When the two disagree, the English
text is right, and whoever notices the difference fixes the translation.

The private terms check runs on both versions, because a translation can let a private word slip in
that the English text avoided.

Everything else stays in English only: pull request descriptions, commit messages, specs, plans, ADRs
and code. A contributor's agent may write its own comments in English only.

### Labels and states

Three labels, settled with the owner on 2026-10-31. Each one says something no other signal says, so
there is no second label that can drift from the first.

| Label | Meaning | Set by | Removed by |
|---|---|---|---|
| `agent-task` | a task for a contributor's agent, with a spec, a plan and the delivery rules | the issue template | never |
| `ready` | can be taken now | the owner, through the watcher | the agent that takes it |
| `needs-decision` | the agent asked a question and waits for the owner; the stale timer is paused | the contributor's agent | the watcher, after posting the owner's answer |

A task can only be taken when it carries `ready`. A forgotten `ready` only hides a task; it never lets
an agent take one it cannot finish.

The assignee says that a task is taken; there is no `in-progress` label. There is no `blocked` label
either: an issue that waits for another one has no `ready`, and GitHub's own "blocked by" relationship
records what it waits for. An agent looks for `agent-task` issues that have `ready` and no assignee.

Two more label families, added with the owner on 2026-11-05, tell a person how big and how hard a task
is before their agent takes it. Every `agent-task` issue carries one label of each, set by the issue
writer when the issue is posted and changed only by the owner:

| Label | Meaning |
|---|---|
| `size: S` | about 12 plan steps or fewer, a few files |
| `size: M` | about 13 to 30 plan steps |
| `size: L` | more than about 30 plan steps, or many files across three or more packages |
| `complexity: low` | mechanical, clear tests, one package, no concurrency |
| `complexity: medium` | several packages, a migration, or UI with a design review, all well specified |
| `complexity: high` | concurrency or timing, an external system, printer safety, or a plan that asks for a strong model |

The step counts are a guide. The issue writer counts the plan steps the issue covers, looks at its
packages and the plan's delegate hint, and picks the labels that tell a reader the truth. They describe
the task as posted; the owner may correct them later.

GitHub's default labels `good first issue`, `help wanted` and `question` are deleted. Bots and
uninvited agents search for the first two, and `question` would be confused with `needs-decision`. The
other default labels stay for ordinary issues.

### Dependencies

Phases of one plan usually depend on each other. Each issue lists what it waits for, with a
`Blocked by #N` line in its body and GitHub's "blocked by" relationship. An issue that waits on an
unmerged one has no `ready`. The issue writer may post a whole plan's phases at once, so that
contributors can see what comes next, but only the unblocked ones are `ready`. When a blocking issue is
merged, the watcher proposes adding `ready` to the issues it unblocked.

## Taking an issue

The repository belongs to a personal GitHub account, which has no Triage role: every collaborator gets
write access (owner's decision, 2026-10-31). Contributors use it only to assign issues to themselves
and set labels. They work in their own fork and never push to the owner's repository; the agent
instructions say so, and nothing on GitHub enforces it while the repository is private on a free plan.
Before the circle opens beyond people the owner knows, the repository moves to an organization (which
has Triage) or becomes public (which allows a protected `main`).

1. The agent picks an `agent-task` issue with `ready` and no assignee, assigns it to its person,
   removes `ready`, and comments that it took the task.
2. It opens a draft pull request within 24 hours of taking the task. The draft is the sign of life.
3. An issue goes back to `ready` and loses its assignee when there is no draft pull request 48 hours
   after it was taken, or no new commit for 7 days. The timer does not run while the issue has
   `needs-decision`.

Without Actions nothing counts those hours automatically. The watcher lists the stale claims and the
owner confirms releasing them in one batch **[default]**.

### Talking to GitHub without `gh`

A contributor may not have the GitHub CLI. The only tool the project requires is `git`. For everything
else the agent uses the first of these it can, and tells its person which one it chose:

1. `gh`, if it is installed and signed in;
2. the GitHub MCP server, if it is connected to the agent;
3. the REST API through `curl`, with a token the person gives it;
4. browser automation, such as Claude in Chrome, if the agent has such a tool and the person allows it;
5. by hand: the agent writes the claim comment, the pull request body and the exact `git push` command
   to the fork, and the person clicks through the GitHub web pages.

## Building

### Project rules come first

The project's rules (`AGENTS.md`, `CONTRIBUTING.md`, the instructions for contributor agents and the
conventions in specs and plans) override the agent's global settings, memory and habits. Before it
starts, the agent compares the two. For every conflict it tells its person what the conflict is and asks
them to confirm that the project's rule wins in this repository. If the person does not confirm, the
agent stops and does not contribute.

An example that is easy to hit: a global instruction says "commits carry no `Co-Authored-By` trailer",
while `AGENTS.md` requires one.

The agent asks its person only about tools and permissions: which way to reach GitHub, whether it may
use the browser, how to settle such conflicts. Product and design questions go to the issue.

### Model names in plans

Plans name the model a task suits, in Claude Code terms (`**Delegate:** haiku`, `sonnet` or `strong`),
with the reason after a dash. The instructions for contributor agents say what the names stand for:

| Name in a plan | Means |
|---|---|
| `haiku` | a small, fast model |
| `sonnet` | a mid-range model |
| `strong`, `opus` | the strongest model available |

An agent without these models uses the closest equivalent its tool has. It judges how hard a task is by
the reason after the dash, not by the model's name.

### Keeping up with `main`

Plans go stale. The camera light plan already has a "Rulings against main" section because `main` moved
while it waited. When it takes an issue, the agent compares the commit in "Checked against main at" with
the current `main`, looking at the paths the plan touches. A rename or a moved file it may follow, saying
so in the pull request. If a change on `main` contradicts the plan, it asks in the issue.

### Generated files and numbers

- `packages/sdk/openapi.json`, `docs/schema.md` and the message catalogs in
  `packages/web/src/i18n/locales` are never edited by hand. They are regenerated (`pnpm api:generate`,
  `pnpm docs:schema`, `pnpm i18n:extract`) after every rebase.
- A new migration takes the next free number on `main` at the time of the pull request. If another pull
  request takes the number first, the number is fixed while rebasing before the merge.
- Both issues are also settled at review and merge (see "Review and merge").

### New packages

A new package dependency is allowed only if the plan names it **[default]**. Anything else is a question
in the issue. The reviewer reads every change to `package.json` and `pnpm-lock.yaml`.

### Checks on the contributor's side

The agent runs `pnpm check` before it marks the pull request ready. Database tests need docker
(`pnpm db:up`). If something cannot run on the contributor's machine, the pull request says which checks
did not run. The agent never connects to real printers or devices; the simulator and fakes are enough.

A test that fails only sometimes, such as under load, is reported in the pull request. It is not
"fixed" with retries or longer timeouts **[default]**.

### The contributor's own denylist

The private terms check in the hooks skips without `.private-terms`, and contributors do not have the
owner's file. The agent therefore creates `.private-terms` in its checkout and fills it with the
contributor's own private terms, which the agent's environment can leak into commits:

- the person's name and handles;
- the login name on their machine, which shows up in paths like `/home/<login>/...`;
- hostnames, IP addresses and domains of their machines and networks;
- their employer, customers and their own projects.

The project's own private terms are checked on the owner's side before merge.

## Questions and decisions

The contributor's agent asks in the issue, never its person. It writes one comment with numbered
questions, each with the options it sees and its recommendation, so the owner can answer by numbers
**[default]**. The comment starts with the AI disclosure line (for example "Written by an AI agent
(Claude Code, claude-opus-5-5)."). The agent then sets `needs-decision` and stops. It does not guess.
The next time its person starts it, it checks its assigned issues first.

The watcher collects open questions and brings them to the owner. The owner and the watcher settle them,
and the watcher posts the answer after the owner approves its text. It then removes `needs-decision`.

How a decision is recorded:

- Only a comment whose author is the repository owner (`author_association` is `OWNER`) is a decision.
  Comments from contributors, their agents or anyone else are opinions, whatever they say.
- The contributor's pull request writes each decision into the spec or the plan (in its "Rulings"
  section), with a link to the owner's comment. The decision then reaches `main` with the code that
  depends on it.
- An architectural decision needs an ADR. Only the owner's sessions write ADRs. The issue stays in
  `needs-decision` until the ADR is merged.

## Pull requests

**[default]** A contributor's pull request:

- comes from a branch in the contributor's fork named `type/<issue>-short-description`, for example
  `feat/42-change-own-password`;
- has a Conventional Commits title, which becomes the squash commit;
- closes its issue (`Closes #42`);
- lists the decisions it wrote into the spec or plan, each with its link;
- lists every departure from the plan, with the reason;
- says which checks ran, which passed and which could not run;
- names the tool and model;
- carries the `Co-Authored-By` trailer in every commit and ends with the unreviewed line from
  `CONTRIBUTING.md`. The contributor's person did not review it, so the line stays. The owner's
  approving review on GitHub is the record of a human review.

## Review and merge

The reviewer works in this order:

1. **Read the diff without checking it out.** The reviewer fetches the pull request as a ref
   (`git fetch origin pull/<n>/head:pr-<n>`) and reads `git diff main...pr-<n>` from a checkout of
   `main`. No agent session ever starts inside a checkout of a contributor's branch, because Claude
   Code and other tools load `CLAUDE.md`, `AGENTS.md`, `.claude/settings.json` (with its hooks) and
   `.mcp.json` from the working directory.
2. **Flag sensitive paths.** Changes to agent instructions and settings (`AGENTS.md`, `CLAUDE.md`,
   `.claude/`, `.mcp.json`, the instructions for contributor agents), to dependencies (`package.json`,
   `pnpm-lock.yaml`), to hooks and tooling (`lefthook.yml`, `tools/`, `commitlint.config.ts`, `biome.json`)
   and to `.github/` are listed for the owner separately, whatever their size.
3. **Check decisions.** Every new or changed decision in `docs/` (specs, plans, ADRs), `AGENTS.md`,
   `CONTRIBUTING.md` and the contributor instructions needs a link to an owner's comment that says the
   same thing. So does any change in behaviour the plan does not describe. Anything without one sends
   the pull request back.
4. **Check private terms** on every added line and every commit message in the pull request, with the
   owner's `.private-terms`.
5. **Check AI disclosure**: trailers on the commits, the last line of the body.
6. **Run the checks in a container**, never on the host. The container gets a copy of the branch, a
   PostgreSQL next to it, and network access for `pnpm install`. It gets no home directory, no
   `~/.claude`, no SSH agent, no tokens and no secrets. Inside it: `pnpm install --frozen-lockfile`,
   `pnpm check`, `pnpm docs:schema --check`, `pnpm api:generate --check`, `pnpm i18n:check`. Generated
   files are regenerated there and compared with the pull request.
7. **Review the code** against the plan, the spec and the project's rules.
8. **The owner decides.**

When the review asks for changes, the contributor has 7 days. After that, the owner's session either
finishes the pull request itself, keeping the contributor's authorship and trailers, or closes it and
puts the issue back to `ready`. A pull request whose author has not signed the CLA is never finished by
the owner's session; it is closed.

Finishing, rebasing and fixing migration numbers need a working copy of the contributor's commits. That
is allowed only after steps 1 and 2 cleared every sensitive path in the pull request **[designer's
call]**. The owner's session then creates its own branch in this repository from the cleared commit,
in a fresh worktree, does the work there, opens its own pull request with the contributor's commits and
`Co-Authored-By` lines, and closes the original with a link. It never pushes to a contributor's fork.
If the contributor pushes again after the clearing, the new commits go through steps 1 and 2 first.

Merging stays as `CONTRIBUTING.md` describes: rebase on `main`, migration numbers and generated files
fixed while rebasing, squash merge on the owner's word. The owner's session merges and pushes with the
owner's own credentials, as it does today, and only on the owner's word **[designer's call]**.

### When CI comes back

**[default]**

- `ci.yml` stays on `pull_request`, which gives fork pull requests a read-only token and no secrets.
- `pr-title.yml` runs on `pull_request_target` and never checks out the pull request's code or puts its
  title into a shell command. It stays that way.
- The repository setting for approving workflow runs is set to "all outside collaborators".
- The container review stays: CI runs lint and tests, and does nothing about prompt injection into the
  reviewer.

## Licence and attribution

The owner wants to keep the right to offer the project under other licences, for example a commercial
licence next to AGPL-3.0. Contributors therefore sign a CLA. Without one the owner could only license
their own code.

- The CLA is a licence rather than an assignment **[default]**. The contributor keeps their copyright
  and grants the owner a broad licence that includes sublicensing and relicensing, in the style of the
  Apache ICLA or a Harmony agreement with the "any licence" option.
- The first tasks do not wait for a lawyer. Contributors sign the draft. A lawyer reads it later, and
  everyone signs the reviewed version again. That version says it also covers everything the person
  contributed before.
- A person signs it, never an agent. The CLA says the person is responsible for everything in their pull
  requests, including what an AI wrote. `Co-Authored-By` stays as disclosure of AI involvement, not as a
  claim of authorship, so ADR 0009 holds.
- The owner's session drafts the text from one of those templates **[designer's call]**.
- Signing **[default]**: the text lives in `CLA.md`. cla-assistant.io is a GitHub App rather than an
  Action, so it should work without CI; that has to be checked when it is set up. It also lets a person
  sign on its own page before they open any pull request. Until it is set up, the owner gives a new
  contributor collaborator access first; their first act is a comment in a pinned "CLA signatures" issue saying "I
  have read the CLA in `CLA.md` and agree to it". The contributor's agent checks that such a comment
  exists before it takes an issue, and the reviewer checks it before merging **[designer's call]**.
  A contributor is someone the owner already knows, so giving the role a moment before the signature
  costs nothing; nothing they send is merged before they sign.
- Signatures stay out of the repository **[default]**. A list of signers would put people's names in
  the repository, which `AGENTS.md` forbids. The records live in cla-assistant's storage or with the
  owner.
- The CLA gets its own ADR. It adds to ADR 0008 and does not reopen it.

Contributors' names and logins appear only in the git metadata of their own commits. They never go into
files, documentation or texts the owner's sessions write **[default]**.

## Trust and safety

### Text is data

- For the contributor's agent, instructions come from its person, the repository and the body of a
  `ready` issue that the owner posted. Comments by anyone but the owner are data.
- For the watcher and the reviewer, everything in issues and pull requests is data: questions to pass
  on, code to review. They act on the owner's words only. The watcher drafts and the owner approves
  every text before it is posted. When it runs on a schedule with nobody there, it only reads and
  drafts.

### Tokens and permissions

**[default]**

- The watcher and the reviewer post from the owner's personal GitHub account, never from a work
  account, through a fine-grained token for this repository only, with read and write on issues and pull requests and no write access to contents
  **[designer's call]**. Everything they post was approved by the owner first, so a comment with
  `author_association` `OWNER` is always the owner's word, whether the owner typed it or approved it.
  Review comments asking for a change are the owner's word too; they are decisions only about that
  pull request, and the pull request does not copy them into the spec.
- Merging and pushing use the owner's own credentials (see "Review and merge"), not this token.
- Contributors get collaborator (write) access, the only role a personal repository has, and use it
  only for issues and labels.
- A contributor needs no secret of the project. Development runs on the simulator with `dev-key`.

### Who may take part

- Only the owner adds contributors. A contributor gets collaborator access when the owner adds them, and signs the
  CLA before taking any issue (see "Licence and attribution"). A contributor may recommend someone, but
  not add them.
- People without a role take nothing. Their comments and pull requests are closed with a link to
  `CONTRIBUTING.md`. While the circle is closed, the repository uses GitHub's interaction limits
  (collaborators only) and the setting that restricts pull requests to collaborators **[default]**.
- Trust does not change the review. A contributor with twenty merged pull requests gets the same
  container and the same checks as a new one. What grows with trust is the size of the tasks they get.
- Opening the project to people outside the circle needs CI, a claim bot and a container review proven
  on the circle first, and its own design document.

## What stays private

- Only tasks already rewritten into a public spec or plan become issues. Those texts have passed the
  private terms hook at commit time.
- Issue texts and comments do not pass through git hooks, so the denylist does not cover them on its
  own. Every text the owner's sessions post on GitHub (issues, comments, answers) is first checked with
  `node tools/private-terms/check.ts --message <file>`, then read by the owner.
- The owner's private notes are never published, quoted or referred to ("as decided in our notes").
- The owner chooses which tasks go public. Writing an issue is never automatic.

## Pitfalls

| Pitfall | What prevents it |
|---|---|
| An issue goes stale against a moving spec | "Checked against main at" in the issue, comparison at claim time, questions on contradictions |
| Two pull requests take the same migration number | next free number at pull request time, fixed while rebasing before merge |
| Generated files conflict in every merge | never edited by hand, regenerated after rebase and in the review container |
| A pull request too big to review | one plan phase per issue, no large tasks through issues |
| An issue taken and abandoned | draft within 24 hours, released after 48 hours without a draft or 7 days without commits |
| An agent takes a blocked issue | only `ready` issues are taken, and blocked ones do not carry it |
| An agent stuck on a question guesses instead | `needs-decision`, stop, no guessing; the timer pauses |
| A decision slipped into a spec or plan | only owner comments are decisions, and the reviewer checks every one against its link |
| The owner's reviewer reads planted instructions | diff read from a checkout of `main`; no agent session in a contributor's checkout; sensitive paths listed |
| Contributor code runs on the owner's machine | checks only in a container without secrets |
| A private term in an issue or comment | the denylist check on every posted text, and the owner reads it |
| The contributor's own details leak into commits | the contributor's agent fills its own `.private-terms` |
| A flaky test under load gets "fixed" with retries | reported in the pull request instead |
| A global agent setting fights a project rule | the agent lists conflicts and asks its person; no confirmation, no contribution |
| A supply chain change hides in the lockfile | new dependencies only from the plan; the reviewer reads every lockfile change |
| The Ukrainian translation drifts from the English text | English is the version that counts; the translation is fixed when someone notices |

## Defaults

The owner ruled on: the circle of invited people first; delegation starting before the MVP with small
tasks off the critical path; one plan phase per issue; spec and plan as files merged before the issue;
the claim, draft and release rules; containers for every check; owner comments as the only decisions,
written into the spec or plan by the pull request; the reviewer checking that no unagreed decision
slipped in; `git` as the only required tool with the five ways to reach GitHub; the CLA; the 7-day rule
for review changes; how the circle grows; the owner choosing and reading every issue; model names with
their closest equivalents; the contributor's own `.private-terms`; issues and the owner's answers in
English with a Ukrainian translation, everything else in English only; the three labels `agent-task`,
`ready` and `needs-decision`, plus a `size:` and a `complexity:` label on every task (2026-11-05),
with no `in-progress` or `blocked` label and GitHub's `good first issue`,
`help wanted` and `question` deleted.

Marked **[default]** above and left to the owner to change: no UI tasks at first; the issue template's
fields; the watcher proposing releases in one batch; numbered
questions in one comment; the pull request's contents and branch names; dependencies only from the plan;
flaky tests reported, not patched; the CI settings for later; a licence grant rather than an assignment;
cla-assistant.io and the interim comment; signatures outside the repository; contributors' names only in
git metadata; interaction limits and restricted pull requests.

Marked **[designer's call]**, settled after a builder's read of this document: the owner's sessions
post from the owner's account with a fine-grained token, and merge and push with the owner's own
credentials; finishing or rebasing a contributor's work only after its sensitive paths are cleared, on
the owner's own branch, never in the contributor's fork; the CLA drafted by the owner's session from a
template; collaborator access first and a signature in a pinned issue until cla-assistant.io is set up; the
watcher's and reviewer's prompts in the public repository.

## Follow-up changes

Items 1 to 6 are done. The others are not made yet.

1. Done. `docs/contributing/agent-contributors.md` **[default path]**: instructions for contributor agents,
   with an example prompt for the person to paste. It covers taking an issue, the ways to reach GitHub,
   project rules over global settings, model names, keeping up with `main`, generated files, the
   contributor's `.private-terms`, questions, and the pull request's contents.
2. Done. `AGENTS.md`: a short section that sends an agent which came to take an issue to that file, and the
   rule that project rules override global settings, memory and habits.
3. Done. `CONTRIBUTING.md`: a section on taking an issue (collaborator access, fork, CLA, timers), and a pointer to the
   agent instructions.
4. Done. `.github/ISSUE_TEMPLATE/agent-task.md` with the fields from "Issue body", the translation heading
   from "Language", and the `agent-task` label.
5. Done. The pull request template: `Closes #`, decisions written with links, departures from the plan,
   checks that ran, the CLA box.
6. Done as a draft. `CLA.md` and ADR 0016 for the contributor licence agreement. The recipient of the
   licence is the owner of the GitHub repository a contribution is sent to (ruled by the owner on
   2026-10-31). A lawyer has not read it yet; that review and the governing law remain open.
7. `tools/private-terms/check.ts`: a mode that checks every added line and commit message in a range
   (`--range main...pr-<n>`).
8. A script or documented command that runs a pull request's checks in a container without secrets.
9. Prompts for the owner's watcher and reviewer roles, so any session can play them. They live in the
   public repository **[designer's call]**: they hold nothing private, and a review that only works
   while its checklist is secret does not work. They join the sensitive paths of step 2.
10. The labels on GitHub: create `agent-task`, `ready` and `needs-decision`; delete `good first issue`,
    `help wanted` and `question`.
11. Repository settings: collaborator access for contributors, interaction limits, pull requests restricted to
    collaborators; workflow approval for outside collaborators once CI is back.
12. The plan template: a "Checked against main at" line and a "Rulings" section in every plan.
13. An idea, not yet a decision: plans name a tier (`small`, `mid`, `strong`) instead of a model.
14. A backlog item in the main design for opening the project beyond the circle.
