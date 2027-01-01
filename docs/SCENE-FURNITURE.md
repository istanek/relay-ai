# Relay 3D furniture

The [furniture catalogue](../skills/relay-blender/furniture.py) accepts a list of small JSON objects.
Request `furniture.py` from `read_skill` with `id: "relay-blender"`. It uses
[SceneKit](../skills/relay-blender/scene_kit.py) in a trusted Blender build. The catalogue,
layout validation, bounds and contact checks are also available in standard Python without Blender.

## Place a group

```json
[
  {"id":"Rug","kind":"rug","at":[3,2.4,0]},
  {"id":"Couch","kind":"sofa","at":[3,3.0,0],"size":[2.1,0.86,0.87],"materials":{"seat":"sage"}},
  {"id":"LowTable","kind":"coffee_table","at":[3,1.9,0]},
  {"id":"Flower","kind":"vase","at":[3.25,1.9,0.42]},
  {"id":"Reading","kind":"armchair","at":[1.1,2.15,0],"yaw":65},
  {"id":"Lamp","kind":"floor_lamp","at":[1.36,3.3,0],"watts":9}
]
```

With the helper directory on the trusted script's Python path, pass the parsed list as `items`.

```python
import furniture
from scene_kit import SceneKit

kit = SceneKit()
rows = furniture.validate(items)
print([(r["id"], furniture.bounds(r)) for r in rows])
if furniture.conflicts(rows):
    raise ValueError("Check furniture positions")
by_id = {i["id"]: i for i in rows}
if not furniture.supports(by_id["LowTable"], by_id["Flower"]):
    raise ValueError("Place the vase on top of the table")
report = furniture.build(kit, rows)
```

Each `id` must be unique ignoring case. Use a letter followed by up to 31 ASCII letters,
digits, underscores or hyphens. `kind` selects a catalogue model and `at` is the world position
of its bottom centre in metres. The room uses +Z up. At `yaw: 0` fronts face −Y. A 90° turn
faces +X, 180° faces +Y and 270° faces −X. For a pendant place the top of its cord at
ceiling height. For a picture the back faces +Y before rotation.

`size` overrides local width, depth and height in metres. Each dimension can range from
one quarter to four times the default. Review proportions for your use case. A chair,
bed or sofa height includes its back. Table height gives the top of its working surface.
The optional `watts` value for lamps accepts 0 to 200. A zero value leaves the fixture
unlit with the standard palette. Positive values add a warm point light with an approximate
lumen value for UE transfer. Standard defaults are 12 W for a floor lamp, 6 W for a table lamp
and 18 W for a pendant.

A `pendant` at least 2.5 times as wide as it is deep becomes a linear fixture. Two cables
suspend a steel frame with oak trim and a diffuser. The long axis follows +X at zero yaw.
The fixture splits its total power and estimated lumen output across three warm point lights
so the light sources stay distributed along the bar after Unreal transfer. For a 2.70 m ceiling,
the following bar extends down to 1.74 m above the floor.

```json
{"id":"DiningBar","kind":"pendant","at":[1.59,5.04,1.74],"size":[1.23,0.12,0.96],"yaw":0,"watts":16}
```

## Catalogue defaults

| Kind | Width | Depth | Height |
| --- | ---: | ---: | ---: |
| `sofa` | 2.20 | 0.90 | 0.88 |
| `armchair` | 0.90 | 0.86 | 0.94 |
| `chair` | 0.48 | 0.52 | 0.90 |
| `bench` | 1.60 | 0.47 | 0.86 |
| `stool` | 0.40 | 0.40 | 0.69 |
| `table` | 1.80 | 0.90 | 0.75 |
| `coffee_table` | 1.05 | 0.60 | 0.42 |
| `desk` | 1.40 | 0.70 | 0.75 |
| `office_chair` | 0.66 | 0.66 | 1.10 |
| `bed` | 1.80 | 2.10 | 1.05 |
| `nightstand` | 0.50 | 0.45 | 0.55 |
| `wardrobe` | 1.80 | 0.60 | 2.26 |
| `dresser` | 1.30 | 0.50 | 0.80 |
| `bookshelf` | 1.10 | 0.36 | 2.00 |
| `kitchen` | 2.40 | 0.62 | 0.91 |
| `island` | 1.80 | 0.92 | 0.91 |
| `fridge` | 0.72 | 0.70 | 1.92 |
| `oven` | 0.60 | 0.60 | 0.90 |
| `sink` | 0.90 | 0.62 | 1.12 |
| `floor_lamp` | 0.46 | 0.46 | 1.62 |
| `pendant` | 0.42 | 0.42 | 0.86 |
| `table_lamp` | 0.29 | 0.29 | 0.48 |
| `rug` | 2.40 | 1.65 | 0.015 |
| `plant` | 0.55 | 0.55 | 0.88 |
| `vase` | 0.18 | 0.18 | 0.32 |
| `picture` | 0.80 | 0.04 | 0.55 |

## Finish, verify and transfer

Install your PBR palette in the same kit before calling `build`. The built-in fallback materials
are `oak`, `steel`, `seat`, `linen`, `brass`, `ceramic`, `stone`, `glass`, `sage` and `diffuser`.
Use `materials` to map these roles to other materials registered with the kit.
Unknown fields or unregistered target names fail before any geometry is made.
Each item gets an editable pivot and collection called `F.<id>`. The report records its placement,
bounds and number of parts. Reusing the same ID in a new revision preserves the transfer group.
Build a maximum of 256 items at once in a fresh scene. Keep the aggregate model within
the [transfer limits](SCENE-WORKFLOW.md), including 128 lights.

`bounds(item)` returns the axis-aligned planning envelope as two XYZ vectors.
`conflicts(items, clearance=0)` returns pairs of IDs that overlap vertically and horizontally.
It uses oriented rectangles with an optional horizontal margin in metres. Touching is allowed
at zero margin. A same-level rug can overlap another furniture type so chairs can stand on it.
`supports(parent, child)` projects the child's rotated footprint onto the parent's local axes and
checks the base against its top within 1 mm. Use it for level rectangular tops. A chair's bounding
box includes empty space, so use the [dining set](../skills/relay-blender/dining_set.py)
for chairs tucked under a table. Model placement envelopes are conservative. Use the
[scene workflow](SCENE-WORKFLOW.md) to check walls, openings, walking clearance, visibility,
real dimensions and final appearance independently.

## Plan before building

The Director runs `rows, repairs = placement.fit(spec, architecture.validate(spec["house"]))`
before constructing the scene. The helper also works in standard Python. Use `rows` as the
input to `furniture.build`. Each repair records an ID, reason and before/after positions.
The source proposal stays intact.

- Set `repair.locked` to a list of IDs to keep in place. The nearest available grid offset
  wins, starting with locked groups and then following proposal order. The default step is
  0.08 m and the search radius `repair.maxMove` is 0.8 m. A radius of zero disables horizontal
  corrections. Steps range from 0.025 to 0.5 m and the radius may span up to 28 steps or 2.5 m.
- A tabletop accessory moves with its support. Locking either keeps the group in place.
  The allowed supports are tables, coffee tables, desks, nightstands, dressers, kitchen
  counters, islands, wardrobes and bookshelves standing on the floor. An unlocked accessory
  up to 1 mm inside its support is lifted to the top. Larger errors need a new proposal.
- A picture must face away from a solid wall and its back must touch that wall.
  The top of a pendant must reach the ceiling. Both use a 1 mm contact tolerance.
- Use `player.at` for the ground-floor capsule centre, 0.88–0.98 m high.
  Player yaw starts along +X. The helper checks a 0.64 m wide square swept 0.7 m
  forward and checks the first 0.23 m of each camera's central ray against furniture
  envelopes. These conservative checks can flag empty space around rotated or hollow pieces.
  Check the finished views and test movement in Unreal.
