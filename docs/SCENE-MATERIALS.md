# Relay 3D materials

The [Blender material library](../skills/relay-blender/materials.py) builds a palette once, then projects UVs on SceneKit meshes. It uses Blender's bundled NumPy and creates PNGs in memory. All source images are packed into the saved Blender file. There are no downloads or model-supplied scripts.

## Building a palette

Use `read_skill` with `id: "relay-blender"` and `file: "materials.py"`. In a Blender script, import the module and `scene_kit` from the helpers directory. In a Director recipe, supply the palette as `materials`. Reuse the role names selected for the house and furniture.

```python
from scene_kit import SceneKit
import materials

kit = SceneKit()
palette = {
    "table": {"preset": "oak", "color": "#a47649", "scale": 1.8, "seed": 41},
    "bench": {"preset": "fabric", "color": "#223b55", "roughness": 0.79},
    "frame": {"preset": "brushed_metal", "color": "#595650", "normal": 0.28},
}
recipe = materials.validate(palette)
receipt = materials.install(kit, recipe)
kit.box("Table", "Top", (0, 0, 0.73), (1.9, 0.9, 0.045), "table", bevel=0.005)
projection = materials.finalize(kit)
```

Add the remaining components before `finalize`. Retain the returned JSON-compatible records with the scene revision. Each installed material includes its normalized parameters and the SHA-256 values of its source images. A material name starts with an ASCII letter and may include ASCII letters, digits, periods, underscores and hyphens, up to 48 characters total. Names must be unique ignoring case.

| Family | Presets | Surface model |
| --- | --- | --- |
| Wood | `oak`, `walnut`, `pine`, `planks` | Long fibres, bent annual rings, pores and knots. The floor preset adds staggered board joints |
| Upholstery | `fabric`, `velvet`, `leather` | Interleaved yarn, fine nap or creased grain |
| Metals | `brushed_metal`, `steel`, `brass` | Directional scratches and roughness |
| Mineral finishes | `concrete`, `stone`, `marble`, `plaster` | Pores, veins and multi-scale variation |
| Courses | `tile`, `slate`, `brick` | Repeating joints, edge relief and per-piece variation |
| Smooth finishes | `paint`, `ceramic`, `plastic` | Low-amplitude colour and surface variation |
| Uniform | `glass`, `light` | Tinted transparency or emission without image maps |

All settings except `preset` are optional.

| Setting | Meaning |
| --- | --- |
| `color` | Six-digit sRGB colour such as `#94714f` |
| `roughness`, `metallic`, `opacity` | Values in 0–1. Roughness is the centre of a varying texture |
| `normal` | Relief multiplier from 0 to 3. Zero omits the normal map |
| `scale` | Physical length of one repeated square in metres, 0.01–100 |
| `emission` | Principled emission strength, 0–10000 |
| `resolution` | Square edge of 128, 256, 512, 1024 or 2048 pixels. The standalone library defaults to 512 |
| `seed` | Integer from 0 to 2147483647. Omit to derive a stable seed from the material name |

The library accepts at most 128 names and 16,777,216 textured pixels per channel per installation. Choose 256 for layout drafts. Raise individual resolutions for close views. `validate` checks the whole palette before any material is installed.

## Mapping and transfer

The projection creates or updates a UV layer called `Relay.PBR` on single-material SceneKit meshes. Local box projection uses the object's scale, orients timber and brushed metal along each face's longer direction, and offsets repeated planks by object identity. To retain a hand-authored active UV layer, first set `obj["relay_keep_uv"] = True`. This preserves its existing texture scale. Inspect curved surfaces for seams. Shared meshes become single-user where necessary.

[scene_transfer.py](../skills/relay-blender/scene_transfer.py) exports the base map as `texture`, linear roughness as `roughnessTexture` and tangent-space normals as `normalTexture`. Each file is named after its content digest. Use unmodified direct image connections for data maps. Normal maps require the Blender Normal Map node in Tangent mode at strength 1 with default UVs. Arbitrary node networks and mapping transforms need baking. Inspect warnings at export.

[scene_sync.py](../skills/relay-unreal/scene_sync.py) creates separate Unreal assets per map role. Roughness uses the red channel, linear sampling and mask compression. The normal sampler uses normal-map compression and flips Blender's positive-green convention at import. Reopening the map checks the data-map inputs, sampler types, compression, colour space and texture bindings. [scene_check.cjs](../skills/relay-unreal/scene_check.cjs) verifies saved channel assets, source digests and receipts. See [the full workflow](SCENE-WORKFLOW.md) for editor commands.

These are editable static surfaces. The glass preset approximates thin glass through alpha. The normal map affects shading and leaves collision geometry unchanged. Compare both engines under the intended lights before accepting a finish.
