# Relay AI 4.0.0

## Windows installer refresh · 2 January 2027

Already installed 4.0.0 on 1 January? Close Relay, download the updated Windows installer
and run it again. The version number stays **4.0.0**. Check **Settings → About** for this
refresh heading and compare your download with the new **SHA256SUMS.txt**.

### Choose a team from Telegram

Ask Spark to build an app. If Relay suggests Mia, you can see who will write the code,
who will review it and which models they will use. Choose the team, stay with Spark or
cancel. The card follows their progress. An accepted coding team stays with the chat for edits.

Your paired chat also receives questions, one-time approval requests and files such as pictures
and HTML pages. Approvals for tasks created through that chat reach it on later scheduled runs.
Use **/status** to bring back pending buttons. Telegram connections now retry alternate routes
while keeping certificate verification on.

### Manage tasks and connected services

- Ask your agent to change a saved schedule in place. Removing a task keeps its run history
  out of Recent chats.
- Choose read, write and delete permissions separately for each Google Workspace service and
  agent. New permissions can require Google consent. Confirm changes such as sending mail,
  editing your own Drive files or cancelling calendar events. Only explicit cleanup rules
  saved on a task can authorize matching deletions in advance.
- Give one agent an X API app-only Bearer Token to read public posts. X may charge per request.
- Set up Jev or a local decision model once. Choose routing, assistance and final answer
  checks separately for each agent.

## 3D scenes and service delivery

You can now give Relay a floor plan or a set of photos and work with it on a 3D scene.
Start with a rough layout, look at the result from different angles and ask for changes.
You keep an editable scene so you can carry on in Blender.

## From a reference to a room

Try asking Relay to build the room in a photo, keep the windows where they are and show
you a view from the doorway. With a vision model and Blender set up, Relay can compare a
preview with the reference and show other angles that make gaps and floating objects easier
to spot. Give it a known measurement if scale matters. Check dimensions before relying on them.

## Take the scene into Unreal Engine

Relay can help move a static Blender scene into Unreal Engine, check where objects landed
and inspect the starting view. If the editor or a required connection is unavailable, you can
keep the Blender work and pick up the Unreal checks later.

Have overlapping photos of the same subject? The optional RealityScan workflow helps you
check which photos line up before you spend time building a mesh.

## Fewer repeated actions

If a connected service has already accepted a message and the agent tries to send the same
action again, Relay can catch the repeat before it goes out. This also works when you continue
the task. Relay gives likely outgoing messages priority over short labels in scripts when it
decides what to double-check. Keep approvals on for actions you want to review yourself.

## Getting started

The Windows installers include Relay’s 3D guides and helpers. Blender, Unreal Engine,
RealityScan, their connections and model files are separate. You only need the tools for
the workflow you choose. Your existing chats and agents use the same local profile.

Close Relay and run the **x64** installer for Intel or AMD, or **arm64** for Windows on ARM.
Both installers are unsigned, so Windows may show a warning. Open **Settings → About**
to check for **4.0.0**.

See the [3D setup guide](../SCENE-WORKFLOW.md), [tester guide](TESTING-4.0.0.md) and
[architecture diagram](../images/relay-ai-architecture-2027-01.md).
