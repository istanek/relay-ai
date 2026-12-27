# Trying Relay AI 3.7.0

Use a fresh folder and made-up data. Keep personal files out of the test. Record which model and connection
you use. Open **Settings → About** and confirm the version is **3.7.0**.

## Chat and settings

1. Switch to **Gradient** in **Settings → Appearance**. Send a message and reopen the conversation.
   Check the contrast of the text, the shadow around the composer and the selected chat. Switch to Black
   and confirm the gradient disappears. Restart and check that your choice stayed put.
2. Open **Agents**. Find an agent by model, clear the search and open a different agent's settings.
   Try a narrow window. Check that the chat and settings buttons remain reachable.
3. In the model menu, pin a model and search for it by connection. Check the selection and the reasoning
   choice after reopening the menu. A pinned model on an unavailable connection should be easy to identify.
4. Ask for a plan with several steps. Fold it while the agent is working, then expand it. Confirm the
   current step is visible. Try this in a delegated chat as well.

## Memory and longer jobs

1. Tell Relay to remember a project name, a time zone and a report format. Repeat with a second project
   in the same folder. Change one value. Start new chats and ask about each project and then both together.
2. Ask for the details of a third project with a similar name. Relay should leave unknown values unknown.
3. Give the agent a sequence of documents with the next filename in each document. Ask for one code per
   line in a single output. Check the order, the first and last codes, and the absence of added labels.

## Files and claims of success

1. Ask for two named files. Check both on disk. A reply that describes a missing file cannot finish the job.
2. Ask the agent to read two named text files and save a summary. Check the run details for complete reads.
   Try a large file that takes several pages. A directory listing does not count as a read.
3. Give it a CSV with a correction and a cancellation. Ask it to keep the last row per ID, remove cancelled
   rows, add the values by city and check the totals against the input. Check the saved totals and the
   explanation separately.
4. Ask for a query with explicit selection criteria in a new file, with no executable test available.
   Check for a draft needing review. A file on its own cannot prove the query works.
5. If the agent cannot finish, compare the status, the final reply and the files. A claim contradicted by
   the checks should stay out of the final reply. An explanation of a blocker can remain visible.

When reporting a problem, include the steps, the expected result and the app version. Review exported run
details for private information before sharing them.
