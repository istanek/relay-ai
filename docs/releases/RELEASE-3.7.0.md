# Relay AI 3.7.0

You ask for a spreadsheet and a short report. The reply says both are ready. You open the folder and find
only the spreadsheet. Relay now checks the files you asked for against what actually landed in the folder.
If one is missing, the agent gets a chance to finish the job.

This update also makes it easier to see which chat, agent and model you are using. Projects that share a
folder get better separation in memory, and long tasks keep more of the details they need to continue.

## Before Relay says the work is done

- **Did the agent read the files?** If you name the inputs for a file job, Relay can check whether the
  agent read them all the way through. Opening a folder or seeing the first page of a long file leaves
  the rest outstanding. If the file changes, the old reading no longer counts.
- **Did it use the right numbers?** Suppose an order was entered twice and later cancelled. Adding up the
  first two rows would count a sale that never happened. For supported tables Relay works out the totals
  separately from the original rows. It can correct a new file, check it again and catch a final answer
  that describes the steps in the wrong order.
- **Which result counts?** In supported logs, Relay can match retries to the original request and check
  which requests were still failing at the end of the period. For a list of release checks it can tell
  which attempt came last even when the file lists them out of order.
- **Can the result actually do what you asked?** A saved query can look right and still return the wrong
  people. When Relay recognises a request like this, it looks for a separate test of the result. If it
  cannot establish that the result works, it leaves the draft for review. The same rule applies when the
  agent is giving its last answer before time runs out.

## Picking up where you left off

- **Project details stay with their project.** If you ask about a named project, Relay filters out notes
  about other projects in the same folder. You can still ask about several projects together. When you
  change a saved detail, a new chat should use the newer value.
- **Long tasks keep their place.** When Relay shortens a long chat to make room, it keeps a record of
  outstanding files and progress through a sequence of documents. If progress stops, Relay limits repeat
  attempts so you can see what still needs attention.

## Around the app

- **Find an agent.** Open **Agents** and search by name, description, model, connection or status.
  Each card shows what the agent can use. Open a chat or change its settings from the same card.
- **Choose a model.** The current choice is easier to spot. Search by model or connection, pin a favourite
  and change its reasoning level where supported. A pinned model that is offline stays visible.
- **See where you are.** The sidebar highlights the open chat. Long task plans follow the current step,
  and you can fold the plan away without stopping the work.
- **Try the new background.** Choose **Settings → Appearance → Gradient**. The chat box keeps its raised
  appearance when you send the first message. Agent cards and settings use the same style. You can switch
  back to **Black**, **Dark**, **Light** or **System** at any time.

## After you update

Close Relay, run the Windows installer for your computer and keep your usual installation folder.
Choose **x64** for Intel or AMD and **arm64** for Windows on ARM. Open **Settings → About** to check for
**3.7.0**.

You may see **Needs review** more often. Open the run details to see what Relay could establish and what
remains uncertain. If you have a test for a file, give the agent the exact test and the filename.
Your usual permissions still apply. Relay cannot check every kind of request, and a passing test only
covers what that test measured.

See the [tester guide](TESTING-3.7.0.md) and [updated architecture diagram](../images/relay-ai-architecture-2026-12.md).
