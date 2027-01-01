# Relay AI 4.0.0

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
