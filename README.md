# cmux for Windows

A window for running Claude Code, Codex and Google's Antigravity CLI (Gemini) side by side on Windows.
It recreates the core ideas of [cmux](https://github.com/manaflow-ai/cmux), which runs only on macOS.
All code here is new. No cmux code was copied.

## Start

Needs Windows 11, Node.js 22.12 or later, and Git.

```powershell
npm install
npm start
```

The first start adds **cmux for Windows** to the Start menu. To keep it on the taskbar, open Start, type `cmux`, right-click the result and choose **Pin to taskbar**. After that, one click on the taskbar starts it.

The project dropdown is at the top left and shows the name of the open project. It opens by itself when no project is open. Type in its search box to narrow the list, and pick a project to open it or to go back to it. The list shows every folder that Claude Code, Codex or Antigravity has worked in, from their apps or a terminal, with the newest session first, and the git repositories directly inside those folders. **Other folder** opens any other one. Then pick what to run in the pane.

**New project** in the sidebar starts a project from nothing. Type a name and press Enter. The app makes the folder, runs `git init` in it, and opens it on the choice of agent. The folder goes where most of your projects already are, and the box shows its full path before you create it. **Other place** picks another location, which the app remembers. A name that already exists there is refused, so no existing folder is changed.

**Claude: earlier session**, **Codex: earlier session** and **Gemini: earlier session** start the agent on its own list of past sessions, including the ones started in its desktop app, an editor or another terminal. Antigravity shows its desktop app's conversations on the **Other** tab of that list.
If an agent is not installed, the pane shows the install command and asks before it runs it.

Each agent uses the account its own tool is signed in to. A Claude pane that finds Claude signed out starts Claude's browser sign-in first, and panes that start together share that one sign-in. Codex and Antigravity open their own sign-in screen.

## What it does

- Each workspace is one project folder. The sidebar shows its git branch, agent status and latest message.
- The sidebar lists the TCP ports that a workspace's panes listen on, such as a dev server's 5173. The list updates every 15 seconds.
- The sidebar links the pull request of the workspace's branch, with its state. This needs the [GitHub CLI](https://cli.github.com), signed in with `gh auth login`.
- Every open project has its own share of the window, side by side, so several projects are worked on at once. The corners button in a pane's title bar (Ctrl+Shift+F, or a double click on the title bar) fills the window with one project, and brings the others back.
- Inside a project, panes split right and down. Each holds Claude, Codex, Gemini, PowerShell, a web browser, or 3D models and artifacts.
- Several agents work on one project at once, each in its own copy if you want, so that none overwrites the work of another. See [Several agents on one project](#several-agents-on-one-project).
- The **+** next to an open project in the sidebar adds an agent to it, in the largest pane of that project.
- The **3D + artifacts** button in every terminal's title bar opens what its agent made next to that terminal: 3D models, web pages, pictures, PDFs and Claude's artifacts. A second click closes it. No such pane opens on its own. See [3D models and artifacts](#3d-models-and-artifacts).
- The small arrow left of an open project unfolds its running agents and terminals, each with its state and latest message. A click goes to that terminal. The app remembers which projects are unfolded.
- The sidebar folds away to a narrow strip of icons with the button at its top right, or Ctrl+Shift+B.
- **Tasks** in the sidebar (Ctrl+Shift+P) shows who works on what. **Running now** lists every agent that works or waits for you, in all projects, with its task, its project, its copy and since when. **All projects** is a tree below it: the project, its branches, on each branch the Claude, Codex and Gemini sessions with the newest first, and under a session the steps its agent wrote down. A session and a project show a bar and a count such as "3 of 7", and a copy shows how many files differ from the project. **Working**, **Needs you** and **Finished** narrow the tree. A click on a task goes to its terminal, or opens a terminal that picks the session up. The numbers on the button count the agents that wait and that work, also while the list is closed. See [Tasks](#tasks).
- **All terminals** (Ctrl+Shift+A) shows every running terminal of every project at once, each one live. A click zooms that terminal in.
- While one project fills the window, the terminals of the other projects stay live in a strip on the right. A click on one switches to it.
- **All terminals** and the strip show each agent's state and latest message, such as "Working: add the mounting holes".
- **Usage** in the sidebar shows how much of your Claude, Codex and Gemini plans is used up, as three circles. A click opens the session and the week of each, with what is left and when it starts again. The app asks each agent's own program (`claude -p /usage`, `codex app-server`, `agy usage`) at the start, every five minutes and when the panel opens. Asking uses none of the plan.
- **Help** in the sidebar explains every part of the window in one panel.
- With the GitHub CLI (`gh`) signed in, the sidebar lists your own GitHub repositories under their GitHub names, each matched to its folder by the folder's `origin` address, with GitHub's push dates. A repository with several copies on disk uses the copy that sits with the most other repositories. Folders used in the last 14 days are listed too, also when they are not on GitHub. Without `gh` or the network, it lists the folders the agents have worked in.
- A project made in Claude, Codex or Antigravity appears in the sidebar by itself, at once when you come back to this window, or within a minute while you stay in it. The app reads those programs' own records and never writes to them. It does not pull from GitHub.
- The sidebar lists the open projects, and under them the recent ones by name, last opened first. One click opens a recent project on the choice of agent.
- The project list can be ordered by last opened, by last push to GitHub, or by name, and shows both dates under each project. The push date is the newest commit the repository has on its remote, read from this computer without the network.
- Each terminal has a folder button in its title bar. It opens the project list and moves that one terminal to the chosen project, where its agent starts fresh.
- An agent starts on a set model with nothing to choose: Claude on Opus 5.6, Codex on GPT-6.3-Astra, Gemini on Neon (XHigh). When an agent no longer offers that model, it starts on its newest one. The names are in `agentModels.js`.
- Each agent pane has a model list in its title bar, with the newest model marked. A pane narrower than about 300 pixels hides it until the pane is wider, for example with the corners button. Picking a model restarts that agent with it, and the agent goes on with its conversation if you had typed something.
- A terminal gets a pulsing amber ring while its agent needs an answer, and a blue one when its agent finished and you have not looked yet. Windows shows a notification for both.
- When an agent ends, a line at the bottom of its pane says so, and **Start again** brings it back with its conversation.
- Every terminal returns when the app is opened again, and each agent has its conversation back. Codex and Gemini take the conversation that the app saw in the pane. When it did not see which one, they take the newest in that folder, or show their list when another pane of the same agent works there or the conversation came from that list.
- An agent that worked or waited for your answer when the window closed, the app crashed or Windows shut down says so at the bottom of its pane. **Continue** starts it again with the request to go on where it left off. **Not now** removes the line. With two or more such agents, **Continue all** in the sidebar does it for all of them. Nothing is sent without a click. When the app did not see which conversation a Codex or Gemini pane had, the line has no **Continue**.
- **Restart** in the sidebar closes the app and opens it again, for example after an update of its code. Each agent that works is told to finish its step and end its turn, and a line at the bottom shows who the app waits for. After 2 minutes the line offers **Restart anyway**. **Cancel** tells those agents to go on. After the restart the agents that worked go on by themselves. One that had asked you something shows the line with **Continue**. See [Restart from a terminal](#restart-from-a-terminal).
- A PowerShell pane returns as a new shell in its folder. What ran in it, such as a dev server, is not started again, and its earlier output is gone.

## Several agents on one project

Two agents in one folder overwrite each other's files. So when a project already has an agent, the start screen of the next one asks where it should work:

- **In its own copy of the project.** Type what it will work on, such as "front end". The app makes a git worktree on a branch of that name, in `.cmux-win\worktrees` in your user folder. The project folder does not change.
- **In the project folder**, together with the others.
- **In a copy that exists already** and has no agent.

The title bar of an agent in a copy has a button with the branch's name. It opens a panel with the files that changed, and these buttons:

| Button | What it does |
| --- | --- |
| **Add to main** (or the branch the project is on) | Commits what the agent left uncommitted in the copy and merges the branch. It is tried first without touching a file. When both sides changed the same lines, nothing changes, and the panel offers to let the copy's agent join the versions. Changes in the project folder that are not committed are never overwritten. |
| **Go to its terminal**, or **Open an agent in it** | Shows the copy's agent, or starts one there |
| **Delete the copy** | Deletes the folder and its branch, after a question when it has work that is not in the project |

Closing an agent keeps a copy that has work in it. A copy without any change goes together with its last pane.

A copy starts from the last commit. It does not have changes that are not committed yet, or files that Git ignores, such as `node_modules` and `.env`, so the agent installs or creates those again. A project without a git repository and a first commit has no copies. The panel lists the changed files without showing the lines in them.

## Keys

| Key | Action |
| --- | --- |
| Ctrl+Shift+N | Project dropdown |
| Ctrl+Shift+A | All terminals at once, and back |
| Ctrl+Shift+F | Fill the window with the current project, and back to all projects side by side |
| Ctrl+Shift+B | Fold the sidebar away, and back |
| Ctrl+Shift+P | Tasks, and back |
| Ctrl+1 to Ctrl+9 | Go to workspace |
| Ctrl+Shift+D / Ctrl+Shift+E | Split right / down |
| Ctrl+Alt+arrows | Move between panes |
| Ctrl+Shift+W | Close pane |
| Ctrl+Shift+U | Go to the next waiting agent |
| Ctrl+Shift+M | Speak: say or type a prompt in a box |
| Ctrl+C / Ctrl+V | Copy a selection / paste |
| Shift+Enter | New line in an agent's prompt |
| Ctrl+click | Open a link |
| F6 | Go to the next part of the window: sidebar, tasks, terminal |

The app's keys do not work while a web page has the focus. Click a pane or the sidebar first.

## Restart from a terminal

An agent, or a command in any pane, restarts the app with one request. The address and the token are in each pane's environment, and a request without the token is refused.

```bash
curl -X POST -H "X-Cmux-Token: $CMUX_TOKEN" -H "X-Cmux-Pane: $CMUX_PANE" "$CMUX_RESTART_URL"
```

```powershell
irm $env:CMUX_RESTART_URL -Method Post -Headers @{ 'X-Cmux-Token' = $env:CMUX_TOKEN; 'X-Cmux-Pane' = $env:CMUX_PANE }
```

The answer comes at once and asks the agent to end its turn. The app waits for it as for the others. A plain terminal is not waited for, so what runs in one is stopped.

## Agent status

- Claude reports its own status through hooks. The app passes them with `--settings`, so your Claude settings stay unchanged.
- Codex sends terminal notifications, which the app turns on for its own panes.
- Antigravity sends them only after you turn on **notifications** in its `/settings`.
- Google moved free, Pro and Ultra accounts from `gemini` to `agy` on 18 June 2026. The Gemini button runs `agy`, or `gemini` when only that is installed.

## Tasks

The list reads the records that the agents keep on this computer, and never writes to them. Reading starts when the list is first opened, or when a Codex or Gemini pane starts. After that, whatever an agent writes shows within a second. The lists of Codex and Antigravity are SQLite databases, and SQLite writes a file beside a database that it reads. So each reading works on a copy in the temporary folder, which is deleted right after.

| Agent | Sessions from | Steps | State |
| --- | --- | --- | --- |
| Claude | `.claude\projects\<folder>\<session>.jsonl` | The plan of the Claude desktop app (`update_plan`). Claude Code in a terminal writes no step list, so its sessions show only their state. | The last turn: running, ended or interrupted |
| Codex | `threads` in `.codex\state_<n>.sqlite`, and each thread's record in `.codex\sessions` | `update_plan`, which Codex has not written since May 2026 | `task_started`, `task_complete`, `turn_aborted`, and a question (`request_user_input`) |
| Gemini | `conversation_summaries.db` in `.gemini\antigravity` and `.gemini\antigravity-cli`, and each conversation's `transcript.jsonl` | `update_steps` | The last turn, and a question (`ask_question`, `ask_permission`) |

- A session that runs in a pane of this app shows that pane's state, which Claude reports through its hooks. Any other session shows what its record says. A record that says "working" counts for five minutes after its last line, or after the last line of one of Claude's subagents.
- A permission prompt of Claude leaves no line in its record, so **Needs you** shows for Claude only in a pane of this app.
- Left out: subagents, sessions in a folder that is gone, sessions in the agents' own scratch folders, and threads on claude.ai.
- An agent that writes no steps shows its state, since when it works, and how many files it changed in its copy.
- The first reading takes the last 2 MB of each record. A step list written before that shows when the agent writes it again.
- Codex packs a record away about a week after its session ended. Such a session is listed as finished, without steps.
- A Codex or Gemini pane that this app started fresh is matched to the newest session of that agent in its folder.
- A click on a session that a pane already holds goes to that pane, and starts its agent again if it has ended. The app knows which pane holds a session when the pane was opened from the tree, and for Claude from the first prompt typed in the pane. A session that was picked from an agent's own list of earlier sessions is known only after that prompt (Claude) or once the agent writes (Codex, Gemini), so a click before that opens it a second time. Claude Code 2.1.358 does not report the start of a session to this app's hooks.
- An agent that is installed while the app runs shows its sessions after the app is started again. Until then the tree also keeps a deleted Codex or Antigravity session, and a session whose project folder was deleted.

## Full access

**Full access** in the sidebar is off at first. Turning it on asks once, then starts every new agent without permission prompts:

| Agent | Option |
| --- | --- |
| Claude | `--dangerously-skip-permissions` |
| Codex | `--dangerously-bypass-approvals-and-sandbox` |
| Antigravity | `--dangerously-skip-permissions` |

An agent can then change or delete any file your Windows account can reach. Keep work in Git and backups elsewhere.
Agents that are already running keep the access they started with.

## 3D models and artifacts

Every terminal has a **3D + artifacts** button in its title bar. A terminal narrower than 700 pixels shows it as **3D**. It opens a pane beside that terminal, and closes it again. The pane follows the newest file, so it shows what the agent just made. The button turns blue when Claude made something and the pane is closed.

| Part of the pane | What it does |
| --- | --- |
| **3D** and **Artifacts** | The two tabs, with the number of files on each. 3D has STEP, STL, 3MF, OBJ and GLB files. Artifacts has web pages (HTML), SVG, PNG, JPG, GIF, WebP and PDF files, and what Claude published on claude.ai |
| **←** and **→** | One older, one newer |
| The list | Picks one file, or follows the newest again |
| **Open** | Shows it on the whole screen, inside this app. **Close** or Esc goes back to the terminals |
| **What should change** | Type the change and press Enter. It goes to the agent of that terminal with the name of the file, and the pane shows the new version when the agent has written it |

- A new version replaces the old one within 3 seconds, or up to 20 in a folder with thousands of pictures. A page keeps its place, and a model keeps its view.
- A file name in an agent's output is a link, and a click shows that file in the pane. So does a click on the address of a claude.ai artifact. Ctrl+click opens the address in your browser.
- Drag to turn a model, scroll to zoom, right-drag to move it. The pane title shows the triangle count and the size as width, depth and height. A 17 MB STEP file takes about 14 seconds to draw, and the app stays usable meanwhile.
- Claude reports which files it wrote, also outside the project folder. So with several Claude terminals in one folder, each pane follows its own agent. Codex, Gemini and files that a script writes are found by looking through the project folder, so terminals that share a folder can follow the same one of those.
- An artifact that Claude published without a file on this computer needs a claude.ai sign-in inside the pane. Ctrl+click on its address opens it in your browser instead.
- A web page on this computer gets its own pictures, styles and scripts. It cannot read other files, as in any browser.
- `node_modules`, `.next` and `graphify-out` are left out, and so is everything more than 5 folders deep.
- The start screen of a pane has the choice **3D and artifacts** (key 9) too.

## Skills

Codex and Antigravity can use the skills saved in Claude. Each time one of them starts, the app links every Claude skill into `~/.agents/skills`, a folder both tools read.

- Included: skills in `~/.claude/skills`, skills and plugins synced from the claude.ai account, and skills from plugins that are turned on in Claude Code.
- Links show later edits at once. New skills appear the next time Codex or Antigravity starts in the app.
- Folders you put in `~/.agents/skills` yourself are never changed. To undo the sharing, delete the links there. That leaves Claude's skills alone.
- Left out: Anthropic's skills that only drive Claude's own apps and connectors, listed in `skills.js`.
- A skill that depends on a Claude plugin's hooks or tools may only partly work in another agent.

**Skills** in the sidebar lists the shared skills with what each one says it does, and searches them. A click writes "Use the <name> skill to" into the prompt of the terminal you are in, and you finish the sentence. The skills live in your user folder, so they work in every project.

## Voice

**Speak** in a terminal's title bar (Ctrl+Shift+M) opens a text box in that pane and turns the microphone on. Say the prompt. The words appear in the box while you speak, about a second behind your voice. At each pause the phrase is written once more with cleaner punctuation, about 1.5 seconds later. Correct the words if needed, and press Enter to send them to the agent. Enter in the middle of a phrase waits for its words and sends them too. Shift+Enter starts a new line, Esc closes the box, and the round microphone button stops and starts the listening.

Two speech models write the words on your own computer, through [Transformers.js](https://github.com/huggingface/transformers.js). No sound leaves the computer and no account is needed. Both understand English only.

| Model | Its part | Download | 5 seconds of speech on a Ryzen 7 7735HS |
| --- | --- | --- | --- |
| [Moonshine](https://github.com/moonshine-ai/moonshine) base, `onnx-community/moonshine-base-ONNX` | The words while you speak | 64 MB | 0.25 s |
| [Whisper](https://github.com/openai/whisper) small, `onnx-community/whisper-small.en` | Each phrase again when it ends | 241 MB | 1.4 s |

Each model is downloaded once from Hugging Face into `.cmux-win\speech` in your user folder. Each runs in a process of its own, Moonshine on two processor threads and Whisper on four, so the end of one phrase does not hold up the words of the next. Ten minutes after the last phrase the models leave memory, and the next Speak loads them again in a few seconds.

Only the app's own window may open the microphone. A page in a browser pane gets neither microphone nor camera. Without the `@huggingface/transformers` package the box starts Windows voice typing instead, the same as pressing the Windows key and H. Claude Code also has its own dictation: type `/voice` in a Claude pane, then hold Space.

## Not included

cmux's command line and socket API, SSH workspaces, browser automation and themes.

## Test

`npm test` runs the unit tests, then drives the real app in a hidden window. It uses the clipboard and restores its text.
