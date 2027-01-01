# Relay architecture and exterior context

[Architecture](../skills/relay-blender/architecture.py) builds the shell, partitions, floor structure, stair flights,
doors, glazing and roof of a rectangular house. Optional [site geometry](../skills/relay-blender/site_3d.py)
adds the lawn, entrance path, grass, rocks, trees, hill layers and sky. The scene uses metres with Z up.
All geometry can be exported through the [scene workflow](SCENE-WORKFLOW.md). This is a visualization
model. Structural design and code compliance require separate checks.

## House input

The following example is the value of the `house` field. Set `site` alongside `house` to `true` for the garden.
Use `architecture.validate(house)` for a preflight in Python. It returns dimensions, openings, keepouts
and material assignments without changing the input or importing Blender.

For exposed timbers, add `"beams":[{"x":3.4,"width":0.2,"drop":0.34,"level":0}]` to the house.
These span the full interior depth along Y. Their lower edge must be at least 2.1 m above the floor.
The layout rejects overlap with the stairwell, partitions, other beams or a locked pendant.
For matching decor, use `"style":{"sconces":[{"side":"north","offset":0.6,"z":1.95}]}` on the
outer proposal. Wreaths use the same coordinates under `style.wreaths`.

```json
{
  "width": 10.4,
  "depth": 6.09,
  "levels": 2,
  "height": 2.9,
  "wall": 0.25,
  "slab": 0.20,
  "roof": "gable",
  "pitch": 33,
  "openings": [
    {"id":"entry","side":"south","kind":"door","offset":5.85,"width":1.1,"height":2.1,"open":true},
    {"id":"dining","side":"north","kind":"window","offset":1.26,"width":1.11,"sill":0.8,"height":1.23},
    {"id":"upper","level":1,"side":"east","kind":"window","offset":2.1,"width":1.11},
    {"id":"return","side":"west","kind":"window","offset":1.53,"width":1.1}
  ],
  "partitions": [
    {"id":"hall","start":[7.9,0],"end":[7.9,6.09],"thickness":0.12,
     "openings":[{"id":"access","kind":"door","offset":0.35,"width":1.05}]}
  ],
  "stairs": {"x":8.94,"y":0.95,"width":1.04,"run":4.2}
}
```

- The clear interior starts at the southwest corner (0, 0). East is +X and north is +Y.
  Width is the X span and depth the Y span. Wall thickness extends outwards.
  Each side uses offsets from its minimum coordinate, measured along X on north and south and along Y on east and west.
- `levels` defaults to 1 and supports up to 4. `height` measures floor to floor. Clear height equals
  `height - slab`. Both values apply to every floor. Ground floor is level 0. `roof` accepts `gable`
  or `flat`. Gable pitch is in degrees. Its ridge runs along Y.
- Opening sizes describe the rough opening before the frame. Use unique short ASCII IDs beginning
  with a letter. A window defaults to 0.85 m sill height and 1.25 m height. Door sills are zero.
  By default a door is open 90 degrees. Set `open` to `false` for a closed static leaf.
  Exterior doors have landings and are supported at ground level. They open inward.
- Partition start and end points give the centerline in increasing X or Y order. Their openings
  measure from the start point. A partition door opens to the left when viewed along that centerline.
  For upper partitions specify the level on the partition.
- For multiple floors place one straight flight rising along +Y from its minimum X, Y.
  Flights stack at the same coordinates. A stair needs 0.8 m of clear space at each end.
  The builder uses a maximum rise of 0.19 m per step and requires a tread depth between 0.24 and
  0.42 m. It cuts the upper slabs and adds guards, handrails and individual solid treads and risers.
- The placement report reserves rectangles for partitions, door approaches, swings and stairs.
  Each `keepouts` entry includes its `level` and `bounds` in the order `[x0,y0,x1,y1]`.
  Shared approach areas can overlap where the two door swings remain disjoint. Check other
  routes and landing access in the running editor.

## Builder and checks

Use a fresh SceneKit and a clean `House.` namespace. Supply materials named `wall`, `floor`, `ceiling`,
`frame`, `glass`, `door`, `metal` and `roof`. Optional `house.materials` maps roles to other installed
material names. The director installs the defaults before calling the builder.

```python
report = architecture.build(kit, house)
site = site_3d.build(kit, report)
```

The optional site reserves `Site.` and uses a fixed random seed. The path follows the first southern
door. The southwest camera approach stays clear of tall trees. The sky faces inwards for Unreal.
Site geometry uses its own palette and leaves the scene lights and cameras alone.
The foreground has 44 branching firs and beds of flowering shrubs. Two concentric bands of
inward-facing silhouettes form a distant forest backdrop. The lawn uses a packed tileable color
texture shared by Blender and Unreal. Enabling the site on a gable roof also adds a decorative
chimney stack and exposed rafter ends. The stack has no interior flue or structural function.

Save the returned report as JSON with the Blender revision. Each `walls` entry has an `object`
name such as `House.L0.north`, world-space `origin`, positive offset `axis`, and `normal` pointing
through the wall thickness. `objects` lists stable object IDs. Openings include their wall ID,
center in world metres and dimensions. Frame parts belong to named groups such as `House.L0.O.dining`.

After reopening the saved file, call `architecture.measure(report)`. Inspect `passed`, `issues` and
the `checks` list. Measurements use the evaluated geometry. Checks include inner wall faces,
solid-to-empty transitions around each opening, center heights of slab surfaces and treads, and
overhead clearance above each step. The door obstruction check counts hits on nine sample rays.
It expects zero for an open leaf and nine for a closed one. Metric checks use a 1 mm tolerance
against the input model. Keep the independent drawing reference and Unreal movement and collision
tests in the [scene workflow](SCENE-WORKFLOW.md) for source accuracy and gameplay.

For the live regression test set `RELAY_TEST_BLENDER` to the Blender executable and run
`npm test -- scene-architecture`. It includes a real save and reopen, a blocked doorway, a displaced
wall and tread, open and closed leaves, roof types, site geometry and invalid layout controls.
