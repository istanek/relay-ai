# Testing Relay AI 4.0.0

Use a disposable workspace and copies of your references. Test connected actions with a private
test account or a simulator. Keep your normal approval rules and avoid real recipients.

## Install and reopen

1. Close Relay. Choose the Windows installer that matches your processor.
2. Start the app and check **Settings → About** for **4.0.0** and the new release notes.
3. Check that you can reopen a chat, start a new one and change the selected model.
4. If you have an agent paired with Telegram, check that its private chat still reaches that agent.

## Verify the 2 January installer refresh

1. Compare the installer SHA-256 with the current checksum file. Install over the original
   4.0.0 in a test profile. Check that About shows the refresh date and existing chats reopen.
2. Ask the coordinator in a paired chat to build a small app. Try cancel, working alone and
   accepting the team in separate chats. Check that a second tap cannot start another run.
   Compare the worker’s actual start and review status with the desktop.
3. Use a disposable task to test a question and a one-time approval. Confirm that a request
   from another chat cannot be answered here. Check rich replies and image and HTML attachments.
4. Create a test schedule in Telegram, change its time and check the task ID stays the same.
   Check its next approval in the same private chat. Remove the task and inspect Recent chats.
5. In a simulated Workspace account, enable write and delete permissions separately. Decline
   a change in Auto mode and check that nothing changed. Check a scoped cleanup rule against
   matching and excluded items, including an item above the count limit.
6. With a mock X API connection, check that only the chosen agent can search. Give two agents
   different Jev settings and check that each runs only its enabled checks.

## Build and inspect a scene

Follow the [scene workflow](../SCENE-WORKFLOW.md) to set up your editor and connection.
Check each external program on a machine that has it installed. Record unavailable checks as skipped.

1. With Blender connected and an image-capable model, use a small reference image and a known
   dimension. Ask for an editable scene and a preview. Reopen the saved file in Blender.
2. Ask for a second angle and a change to one object. Check the original file, scale, camera
   and unchanged parts. Look for gaps, overlaps and objects floating above the floor.
3. For an Unreal transfer, use a disposable project. Check the imported geometry, collision
   and starting camera in the editor. Disconnect the editor and verify Relay reports the missing check.
4. With RealityScan configured, try overlapping photos and inspect camera alignment before meshing.

## Check service actions

1. Ask a test agent to change a record and report back in chat. Check the service history for an
   unwanted comment. Repeat with an explicitly requested comment and verify the exact text.
2. Have the agent retry an identical confirmed message in the same task and after Continue.
   The receiving service should record one action. A changed target or a new task should still work.
3. Verify that a read-only tool can run again and that a failed call is never reported as a success.
4. In a long task, compare the work done with the original request. Check that a stopped task
   reports the missing steps and that normal approval prompts still appear.
