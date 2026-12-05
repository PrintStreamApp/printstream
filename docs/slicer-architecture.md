# Slicer architecture

The "slicer" area is **two features that share one data model**, and keeping them
separated is what stops this fast-growing area from turning into a patchwork:

1. **3MF Project Editor**: a BambuStudio-compatible editor for *arranging* a project:
   placing/transforming objects on plates, assigning materials, per-object process
   overrides, and printability. It mutates an in-memory scene and emits a `SceneEdit`.
2. **CLI Slicing Pipeline**: takes a (baked) 3MF and *slices* it with the BambuStudio
   CLI: job queue, profile resolution, the standalone slicer service, and output
   packaging.

They meet at the **shared 3MF model**: the `SceneEdit` contract plus the 3MF
reader/writer. The editor produces a `SceneEdit`; the pipeline bakes it into a 3MF and
slices it. Neither feature should reach into the other's internals: they communicate
through the `SceneEdit` contract and the baked 3MF on disk.

```
  EDITOR  ──emits──▶  SceneEdit (shared contract)  ──baked by──▶  3MF on disk  ──▶  SLICING PIPELINE
 (arrange)                                          buildEditedThreeMf            (BambuStudio CLI)
```

## Where the code lives

| Concern | Layer | Key modules |
| --- | --- | --- |
| **Editor** | web | `apps/web/src/plugins/model-studio/`: `EditorView.tsx` (3D editor), `lib/editorModel.ts` (the editable scene model + `buildSceneEdit`), `lib/editorProjectSource.ts` (where the project is READ from; see below), `lib/threeMfScene.ts` (scene→Three.js), `lib/editorImports.ts`, `lib/meshCut.ts` (Cut tool: plane cut + capped halves, oriented per half, staged as imports), `lib/meshSimplify.ts` (worker-safe, paint-preserving mesh decimation) |
| **Editor** | api | `routes/editor.ts` (save, staged imports, and the no-persist `POST /export-3mf` download bake), `lib/import-store.ts`, `lib/mesh-import.ts` (the per-host parse dispatch: STEP's OpenCASCADE WASM and a zipped AMF's ZIP layer; every parse itself is shared), `lib/three-mf-mesh-extract.ts` (3MF geometry import: first non-empty plate → one part per placed part, helper volumes CARRIED with their subtype but excluded from the merged mesh + re-centring, group re-centred on origin); `lib/three-mf-scene-builder.ts` (`buildEditedThreeMf`) |
| **Slicing** | web | the slice UI in `components/library/`: `SliceFileModal.tsx`, `SliceSettingsPanel.tsx` (`SliceSettingsController`; materials render as compact one-line swatch rows), `MaterialEditDialog.tsx` (the expanded per-material type/preset/color inputs, reached from a swatch row via `MaterialSwatchButton.tsx`, whose menu also assigns the printer's loaded materials directly), `FilamentSettingsDialog.tsx` (material settings), plus `components/ProcessSettingsDialog.tsx`, `components/settings/MachineSettingsDialog.tsx` (printer presets, from the slicing-preset manager) and the per-object settings surfaces inside `SliceSettingsPanel.tsx` and the editor's `editorPanels.tsx`. All three settings dialogs share `components/settings/SettingsCatalogDialog.tsx` + `SettingValueField.tsx` |
| **Slicing** | api | `routes/slicing.ts`, `lib/slicing-jobs.ts`, `lib/slicer-client.ts`, `lib/slicing-presets.ts` |
| **Slicing** | slicer | `apps/slicer/**`: the standalone BambuStudio CLI service (profile resolution, machine-switch, output metadata) |
| **Shared 3MF model** | shared | `packages/shared/src/slicing.ts` (`SceneEdit`, slicing job contracts), the scene/index schemas in `printer.ts` |
| **Shared 3MF model** | api/bridge/shared/web | the `apps/api/src/lib/three-mf-*.ts` modules own the Node ZIP I/O (read + write, re-exported via the `three-mf.ts` barrel); the pure transforms live in `@printstream/shared/three-mf`: the **index** and **scene** parses, and the bake coordinator (`bake-documents`) with focused XML, part-edit, filament-settings, sidecar, clone, mesh-repair, and XML-write modules. Shared by `three-mf-reader.ts`, the bridge's `apps/bridge/src/library-3mf.ts`, and the web's client-side 3MF surfaces (no hand-kept mirror) |
| **Printer retarget** | shared/api | "Save as a different printer": rewrites a project's machine + process settings (no slicing). `packages/shared/src/machine-retarget.ts`, `apps/api/src/lib/save-retarget.ts`. See `docs/project-printer-retarget.md` |
| **Calibration** | api/web plugin | Builds disposable calibration prints (PA towers, flow plates) and runs them through the slicing pipeline + dispatcher. `apps/api/src/plugins/calibration/**`, `apps/web/src/plugins/calibration/**`. See "Calibration (plugin surface)" below |
| **Public editor** (cloud web host) | web | The cloud-only, account-free host of the SAME `EditorView`, at `/3mf-editor`: `apps/web/src/PublicToolApp.tsx` (shell), `LocalProjectEditor.tsx` (file picker + archive), `LocalEditorSurface.tsx` (mounts the editor + the dialogs no slice modal renders), `useLocalSliceSettingsController.ts`, `LocalSlicingPresetsDialog.tsx`, and the `lib/local*.ts` seams (project source, save target, import store, process/filament resolvers, machine retarget, browser preset storage). See "The public editor" below |
| **Public editor** (anonymous api) | api | `private/cloud/public-slicing/routes.ts`, the cloud-only anonymous catalogue (`/api/public/slicing/*`): profiles, targets, bed-model, flush-data/flush-calibration, and builtin-ONLY `resolve-process` / `resolve-filament` / `resolve-machine` |

## Editor catalogue and material readiness

The Bambu Cloud sync badge and preset manager share one workspace-scoped update preview.
Opening either surface checks for outstanding imports, uploads, and deletion decisions; the
manager shows those counts visibly beside its account controls. A completed sync invalidates
both previews and the server's pre-sync cloud listing, so the next check reports what remains
rather than replaying the old count. Skipped or failed work is not assumed to be up to date.

Removing a material in the editor asks for a replacement when the live scene or settings reference
it. The check includes object and part assignments, layer changes, colour paint (including split
triangles), support and support-interface settings, and filament-index overrides at their owning
layer. The opened archive is also scanned for colour paint on plates not yet displayed. Until that
scan succeeds and all plate scenes have merged, source materials retain the replacement prompt.
A material with no references can then be removed directly. The archive scan uses the pinned source
bytes, and `baseFilamentIds` maps its original paint ids through material removals and saves.

Changing slicer versions preserves the selected printer, model, nozzle and plate choices. The new
catalogue revalidates those choices once loaded; a loading catalogue cannot invalidate them.
Unavailable machine choices continue through the existing conflict reporting rather than clearing
intent. Process and material preset ids survive engine changes even when unavailable: the selection
remains unresolved and Slice is blocked until the user chooses a replacement or returns to a
supporting engine. The material row shows "Choose filament" with a warning when its saved choice
is unavailable, and the disabled Slice explanation names the affected material number. A loading
catalogue never re-picks the process from the project-only subset.
Explicitly clearing a preset is also retained. Real machine changes may still select a compatible
process/material alias, but a project process cannot be abandoned until its baked deltas are known.
Machine overrides seed once per file version, not per engine/preset, so a reset to an empty override
map is not undone by a later catalogue switch.

Keeping a preset selected does not freeze its built-in values: engine versions ship their own
preset baselines. Explicit overrides remain on top; untouched inherited values follow that engine.

Optional build-plate meshes and textures belong to one machine/engine selection. Changing that
selection immediately hides the previous assets and shows the plain grid while the new assets
load. Cancelled requests dispose their results, and returning to a previous selection never reuses
an already-disposed resource. The live bed updates before any asynchronous object rebuild, so
a populated plate does not keep the previous mesh while its models are being rebuilt.

The workspace editor holds its preset catalogue against background refreshes. An explicit slicer version change releases that snapshot immediately, including when the destination catalogue is already cached. Successful printer, process, and material preset saves invalidate the catalogue and explicitly refresh the editor's snapshot, as do successful writes from the preset manager and closing it. A manager write retains its refresh callback even if the manager closes before the request completes. The old snapshot stays held until the refreshed catalogue arrives; releasing it before the request completes would freeze the old cached list again. Failed reads retain the held catalogue. Save completion publishes the admitted settings draft before catalogue invalidation can retire its source identity. An open process-settings draft holds its resolver across catalogue-only updates, releasing it when the dialog closes or the actual project source or engine changes. Material initialization runs for every target change even if machine readiness stays true across the switch; otherwise the settings panel can remain stuck loading. Until the new catalogue and machine target are ready, material reconciliation must preserve the session's picks rather than interpret missing options as incompatibility. Initialization fills defaults while preserving valid session presets and edited colours, including on a cached version switch.

Material presets, colours, and nozzle assignments may arrive before their slots. Their initial
seeding must run again when the slots appear, filling missing values while preserving explicit
session choices. A late first material must become sliceable without a second edit.
On reopening, shortened library chip labels can seed provisional preset guesses before the
project index arrives. Exact saved preset names replace only those untouched guesses, even when
compatible profiles arrive later or in batches. Explicit choices and clears retain user intent;
colours are preserved. Saving retires pending guesses before the saved slot ids are rebased.
When a project filament preset is later proven identical to an installed preset and removed from
the picker, late slots can still hold its encoded project id. Reconcile those ids by preset alias
to a compatible installed choice before treating the material as unavailable.

## The no-save-first rule

Every editor edit must work on a model with **no baked 3MF identity yet**: a staged import, a
Cut/Split/Assemble output, or an independent copy. That is a hard contract, not a nicety: the
editor is the only place a project is arranged, and "save, reopen, then you can do it" makes an
edit that the UI already offered silently unavailable or silently lost.

Concretely, a per-object or per-part seam must address the model by its **editor-side identity** and
resolve it to a real `object_id` server-side at bake time. Three established patterns cover every
case; use one, do not invent a fourth:

| Editor-side identity | Carried as | Resolved by |
| --- | --- | --- |
| Staged import | `importId` (+ 0-based solid index for its parts) | `importIdToObjectId` while injecting the import |
| Independent copy | negative placeholder `objectId` | `objectClones` pre-pass (shared `three-mf/object-clone.ts`) |
| Data riding the save/slice REQUEST, not the edit | the same editor-side id | `replacedObjectIds` / `clonedObjectIds` + `rekeyReplacedObjectOverrides` |

The failure has a quiet form worth watching for: a collector in `buildSceneEdit` whose
`placedObjectIds` set is built only from `source.kind === 'object'` accepts the user's edit in the
UI and then drops it at bake time, with no error anywhere.

## Importable formats are one catalogue

`packages/shared/src/import-formats.ts` is the single source of truth for which model formats the
editor can stage as geometry: STL, STEP, 3MF, OBJ, glTF/GLB, AMF and FBX. It owns the extensions, the
user-facing labels, `detectImportFormat`, and the `accept` string every file picker derives from.

That table exists because the same fact used to be written out in six places -- an extension chain
in `mesh-stl.ts`, a format-to-extensions map in the web's import store, a hand-written union on the
staging worker's request, a capability list on each of the two import stores, and two prose strings
in the api's refusals -- and they had already drifted about `.stp`.

The model picker snapshots its selected files before resetting the input, because browsers clear
that live `FileList` in place. Geometry-only 3MF import accepts model entries up to 256 MiB
uncompressed, matching the browser archive and bake budgets, while retaining the shared triangle
limit. The API scene reader uses the same model-entry limit so a large Bambu root model keeps
its part types instead of falling back to generic geometry parsing. A 3MF exported by a modelling service may contain Bambu project metadata and incomplete
filament settings; its origin does not make it geometry-only. Importing its geometry into another
project drops those settings, while opening it as a project retains the normal repair checks.

**Every geometry conversion is shared and dependency-free**, in `packages/shared/src/three-mf/`: `mesh-stl.ts`,
`mesh-obj.ts`, `mesh-gltf.ts`, `mesh-amf.ts`, and FBX scene conversion in `mesh-fbx-scene.ts`, plus
`mesh-extract.ts` (3MF) and `step-mesh.ts`
(STEP's quality settings and per-solid fold). They must stay Node-free and DOM-free, and must not
import `three`: `packages/shared` depends on `zod` alone and is consumed by the api and the bridge.
Only the LOADING is per host -- the OpenCASCADE WASM for STEP, and a ZIP layer for a zipped AMF
(yauzl in the api, fflate in the browser).

FBX follows the same boundary with a heavier parser: each host lazily loads Three.js's maintained
FBX loader, then hands its structural scene to the shared dependency-free converter. The converter
owns units, world transforms, mirrored winding, validation, triangle limits, multi-part naming, and
material-to-triangle assignment. Each host prevents Three.js from performing image I/O during its
synchronous parse, then decodes only embedded PNG/JPEG diffuse textures that are actually referenced
by mesh materials. External texture files are refused rather than requested relative to the app.
Skinned models are refused rather than silently baked in the wrong pose. Three.js's ASCII detector
can reject a valid file when an unrelated character happens to line up with one sampled byte of its
binary signature; `prepareFbxLoaderBytes` adds a legal deterministic comment before ASCII input so
that accidental match cannot decide whether the file opens.

**The parse dispatchers are exhaustive `switch`es with no `default`** (`parseImportedMesh` in the
api, `parseImportMesh` in the staging worker, `parseOnMainThread` in the local store), so adding a
format to the catalogue without teaching all three to parse it fails the typecheck instead of
reaching a user as a file the picker offered and the import then refused.

Four format-specific decisions are ported deliberately and are easy to get backwards:

- **An OBJ is ONE mesh.** BambuStudio never splits on `o`/`g` (`Format/OBJ.cpp:94-99`) -- those are
  material and draw grouping, so splitting would turn a two-colour model into two objects. Polygons
  fan-triangulate and a face with fewer than three vertices is fatal, not skipped. In-file vertex
  RGBA is retained in triangle-corner order, with alpha zero marking an uncoloured corner. It must
  not be attached to welded vertices: two faces can share one position but carry different colours
  there. When an OBJ and its referenced `.mtl` files are selected together, `newmtl`, `Kd`, `d` and
  `Tr` provide per-face colour for corners that have no in-file vertex colour. A `map_Kd` can also
  resolve a selected or same-library-directory PNG/JPEG. The shared sampler repeat-wraps OBJ's
  bottom-origin V coordinate before converting it to the decoder's top-origin pixel rows, then
  bilinearly samples it. Like
  BambuStudio, low-poly textured input is subdivided to roughly 10,000 faces and each resulting face
  uses seven-point triangular sampling before colour clustering. Subdivision never crosses the
  global import triangle ceiling. Staged summaries report whether the source is `vertex`, `material`
  or `texture` without sending the potentially large colour sidecar in JSON. Library-backed imports
  resolve named resources only from the OBJ's own workspace, owning bridge and logical folder, then
  read their bytes through the same bridge-aware file helper as the OBJ. Missing resources fall back
  to flat `Kd`; duplicate names are refused rather than making colour depend on upload recency.
- **An AMF's `<volume>`s are parts**, sharing their object's one vertex pool, which is exactly what
  the multi-solid STEP machinery already means. We honour all five spec units where BambuStudio
  honours only `inch` (`Format/AMF.cpp:280-281`), so a metre-declared file does not open a thousand
  times too small. Both hosts cap the decoded XML at 64 MiB before the in-memory parse, and refuse
  `<constellation>` instances rather than silently dropping their copies and placement transforms.
- **glTF is defined in METRES**, so every coordinate and the node translation column are scaled by
  1000. Embedded PNG/JPEG base-colour textures (GLB buffer views or data URIs), base-colour factors,
  alternate texture-coordinate sets, normalized integer UVs and `KHR_texture_transform` feed the
  same shared texture sampler as OBJ. Repeat, clamp-to-edge and mirrored-repeat sampler modes are
  preserved. Draco-compressed primitives, external `.bin`/image resources,
  and extension-only Basis/WebP textures are REFUSED with a reason rather than partly imported,
  because a scene silently missing half its meshes or colours is worse.
- **FBX declares centimetres per file unit**, so `UnitScaleFactor` is multiplied by 10 before the
  mesh enters the millimetre editor. Every scene mesh keeps its world transform and becomes one
  named part. A mirrored transform reverses triangle winding; a skinned mesh is refused because
  animation has no 3MF representation and importing an arbitrary bind pose would be dishonest.
  Embedded PNG/JPEG diffuse textures, their UV transforms and wrapping modes feed the shared texture
  sampler; explicit flat diffuse materials feed the same mapping flow without subdivision.

Imported source colours use a sidecar rather than changing the geometry transport. There is one editor
with two storage adapters: the API-backed adapter fetches byte RGBA from
`GET /api/editor/imports/:importId/source-colors`, while the browser-only adapter reads the same
triangle-corner data directly from memory. Byte channels are lossless here because the shared
quantizer's first step is an 8-bit histogram, and make the API payload one quarter the size of
float32 with no endian-dependent wire encoding. `source-color-paint.ts` owns deterministic
1-32 colour clustering, Bambu's optional gamma correction, and conversion of whole, two-colour and
three-colour triangles into the existing `paint_color` tree codec. The mapping dialog can match the
palette to current filament swatches, append recoloured variants of compatible project presets, or
skip the source appearance. Gamma correction is a per-device preference and survives later imports.
Its output enters `EditorState.colorPaint` like a brush stroke, so the viewport, undo, material
re-keying, save and slice paths need no separate colour-import format. The same mapper runs for
"Replace with"; replacement first drops every triangle-indexed paint channel from the old topology,
then seeds the accepted source colour paint on the new body.
`apps/web/src/plugins/model-studio/lib/editorGeometryReplacement.ts` owns that swap for all linked
copies, preserving each placement and the object's identity while clearing geometry-bound parts
after the one Undo checkpoint has been recorded.

This covers direct OBJ vertex colours, flat OBJ/FBX material colours, OBJ `map_Kd` textures, embedded
glTF/GLB base-colour textures, and embedded FBX diffuse textures. Texture imports expose
4/8/16/Recommended colour-count choices and a 0-10 smoothing level; smoothing removes isolated
face-label regions without moving the imported geometry. Rotatable Original/Multi-Color preview
tabs compare the retained texture with the current reduced palette without rebuilding the renderer
or resetting the camera as the controls change.

The LIBRARY's `kind` axis (`classifyLibraryFileKind`) is deliberately a separate list: it also
answers for G-code and for files nothing can import, and it calls a `.gcode.3mf` a `gcode` where the
import catalogue calls it a `3mf`. `library-file-kinds.test.ts` pins the two against each other so a
format can never be importable and unclassifiable at the same time -- which would show a file as
"Other" with no thumbnail while the editor opened it perfectly well.

## The editor reads the whole archive, and nothing else

Opening a project downloads the entire 3MF (`GET /api/library/:id/archive`, or the matching
`/versions/:versionId/archive`) and parses it in the tab. `lib/editorProjectSource.ts` is the seam:
`createArchiveProjectSource` for the library host, `createLocalProjectSource` for a host that
already holds the file (the public editor). **Both serve every read (index, per-plate scene, mesh
entries, plate thumbnails) from an inflated archive, through the same
`@printstream/shared/three-mf` parsers.** The editor no longer calls `/plates`, `/scene`, or
`/scene-entry`; those routes remain for the read-only preview and the slim slice/print dialogs,
which want the parsed index and nothing more.

`useEditorProjectSession` owns source creation and disposal, the source-backed query set, and
cache removal when the editor closes. The host still owns a source it supplies to the editor.

Three things follow, and they are the reason for the design:

- **One scene, not two.** While the library host read a server-parsed index and the public host
  parsed its own, the same file could open differently in each, and did.
- **The session is self-sufficient after open.** The project is in memory, so nothing mid-session
  has to ask the server to re-read the file. This is the read half of "author anew": the bytes we
  opened are the bytes we author the next save from.
- **Permission posture.** `/archive` is gated on `library.view`, not `library.download`, so every
  actor who can open the editor still can. The consequence is deliberate: a viewer's tab holds the
  whole file, so `library.download` governs the download *affordances* (export, save-to-disk) and
  is not a hard boundary on the bytes of an openable 3MF.

What it did **not** buy is a faster open. Profiling a 145-object / 21MB project showed every scene
request finishing at 3.7s against ~8s of main-thread work building the scene: the byte source was
never the bottleneck, and blocking is unchanged. The wins are the three above plus a cheap reopen
(the archive revalidates to 304).

Three notes in place because they bit:

- **Serve the archive through `sendModelBuffer`, never a bare `createReadStream().pipe()`.** A raw
  pipe is fine for `/download` (the browser writes it to disk) but its body never completes when
  read back through `fetch().arrayBuffer()` behind the Vite dev proxy: headers and most of the
  body arrive, the tail never does, and the editor hangs on open with no error. Verified directly:
  curl fetched the same URL in 37ms while the browser hung indefinitely.
- The archive uses its own body-stall budget (`ARCHIVE_STALL_MS`) and does not retry: a
  bridge-owned file is pulled and read in full before a byte reaches the browser, so time-to-first-
  byte scales with the whole project on a cold open. It is sent without HTTP gzip because a 3MF is
  already a ZIP; recompressing it delayed the first byte while saving little.
- Download progress is rate-limited before it enters `EditorView` state. The response arrives in
  64 KiB chunks, and publishing every chunk made a 30 MB open rerender the whole editor roughly
  460 times. The limiter always preserves the exact start and finish.
- **A short body must FAIL, not corrupt.** `sendModelBuffer` declares a `Content-Length`, so a body
  that ends early is rejected by the browser instead of being handed to the unzip as a truncated
  buffer, which surfaces as "this file could not be opened as a 3MF archive" and blames the file
  rather than the transport. This matters most because the route is conditional and the ETag is
  derived from METADATA, never from the bytes sent: a body that went out wrong still carries a
  valid-looking tag, gets stored, and every later open revalidates into it. One project stayed
  unopenable in one browser while the identical bytes opened everywhere else. When a bug could have
  put a bad body in a cache, fixing the server is not enough; bump `ARCHIVE_ETAG_VARIANT` to
  orphan those entries.

## Saves are delta-against-the-base, and what that constrains

Before replacing an existing library file, the editor checks only its database version counter
through `GET /api/library/:id/current-version`. This endpoint must stay metadata-only: using the
normal library-file DTO path can ask the bridge to inspect and parse the full 3MF merely to detect
a concurrent save. The progress dialog is delayed for this check because it should normally finish
without becoming a visible step; the request is cancellable and bounded when the backing service
is unhealthy.

A `SceneEdit` is deliberately **not** a whole-file description. A 3MF carries far more than the
editor models (the full process/machine config, slice_info, sub-model layout, vendor metadata), and
the base file is the carrier for all of it, so the edit describes only the domains the editor
owns, and everything else is copied through.

That makes two rules load-bearing:

1. **Within a domain the editor owns, the payload is COMPLETE STATE, never a diff.** A part's paint
   map is the whole desired map for that part; `brimEars` is the whole desired ear set for the
   object; `filaments` is the whole desired filament list. This is why a cleared value can be
   expressed at all (an empty map/list means "remove", which a diff could not say).
2. **An emit may be SKIPPED only when the base file already carries that value.** Skipping is how an
   untouched project avoids a pointless rewrite, but it is only safe because the base still holds
   the answer. The moment the editor synthesises state the base does NOT have, skipping is silent
   data loss.

Rule 2 is the one that has actually bitten, and its subtlety is worth spelling out because the
obvious reading of it is wrong. `desiredFilaments` was gated on "changed versus the base". A new
project's scaffold DOES seed one filament (`POST /editor/new-project`), so "the base has none" is
false, yet an editor-born save passes **`ignoreBaseContent`**, and the route then bakes with
`baseSource = null`. The base file is a save TARGET only; none of its bytes are carried. So nothing
could differ from the scaffold, the list was never emitted, the base contributed nothing, and a new
project saved with its default material reopened with **no materials at all**, which in turn
stranded colour paint, whose codes are filament ids, rendering it in the fallback palette.

The correct question for a gate is therefore not "did the user change it?" and not even "does the
base file contain it?", but: **"will this save carry the base's content at all?"** Since that is not
knowable where most of these values are computed, the safe rule is simply to always emit complete
state for an editor-owned domain and let the writer no-op when nothing differs.

## The `SceneEdit` contract (the seam)

`SceneEdit` (`packages/shared/src/slicing.ts`) is the **locked** boundary between the two
features. The editor's `buildSceneEdit(state)` produces it; `buildEditedThreeMf` (api)
consumes it to rewrite the 3MF's `<build>` section and `model_settings.config`. Per
instance it carries the geometry reference (`objectId` or staged `importId`), `plateIndex`,
decomposed transform (or a full `matrix`), optional `filamentId`, and `printable`.
`placementBedSize` names the bed whose plate-local coordinate frame those transforms use. On a
printer-model change, scene parsing removes each plate's global origin with the SOURCE bed stride,
then translates the plate-local arrangement by the old-to-new bed-centre delta. The bake uses
`placementBedSize` for the target multi-plate grid stride, so later plates reopen where the editor
showed them. This translation preserves layout and is reversible; it never scales or re-arranges
objects.

Per-part extensions ride alongside the instances: `partFilaments` (material
reassignment, only for parts that HAVE a material: normal parts and modifiers, whose
region can change the printed filament. A support blocker/enforcer or negative volume
never carries one, is never given the object's, and never gets an `extruder` written back;
this mirrors BambuStudio, which draws the extruder swatch for `MODEL_PART` and
`PARAMETER_MODIFIER` only. `threeMfPartSubtypeCarriesFilament` in `@printstream/shared` is
the single predicate for it), `objectNames` (renames), and the four paint channels `supportPaint` /
`seamPaint` / `colorPaint` / `fuzzyPaint`: the support, seam, colour, and fuzzy-skin brushes'
complete per-part triangle paint maps (`paint_supports` / `paint_seam` codes: `'4'` enforcer, `'8'`
blocker; `paint_color` whole-triangle states map to 1-based filament ids, '4'/'8'/'0C'/
'1C'...; `paint_fuzzy_skin` is its own attribute even though BambuStudio gives fuzzy skin the same
VALUE as a support enforcer, because a triangle can be both; longer split codes from the source file
are preserved verbatim). A channel is only as good as its READ path: the attribute must be picked up
by every parser and both worker-wire hops (`TRIANGLE_PAINT_SOURCES` in the editor's
`meshParseCore.ts` is the one table they all derive from), because these maps are complete state, so
a channel that fails to load saves back as empty and erases what the file had. The api rewrites a painted
part's `<triangle>` attributes inside the mesh's model entry (root or
`3D/Objects/*.model`); parts never painted in the session are copied byte-for-byte,
unless the save PERMUTES the filament slots (a material reorder or mid-list removal), in which
case the bake re-keys every entry's `paint_color` codes through the old→new slot map
(`remapColorPaintInModelXml` in the shared `three-mf/triangle-paint-codec.ts`), because colour
paint states ARE 1-based filament ids and stale codes silently print painted regions in whatever
material now holds the old number. The same permutation pass re-keys part/object `extruder` and
filament-index metadata in `model_settings.config`, tool changes on unedited plates in
`custom_gcode_per_layer.xml`, the scalar filament-index process keys and layer print sequences in
`project_settings.config`, and drops a same-count `slice_info.config` (its per-id records and
group ids describe the old order).
The editor parses existing paint from the scene-entry XML (`lib/threeMfScene.ts` →
`geometry.userData.supportPaint`/`seamPaint`), renders each channel as a
vertex-coloured overlay (blue/red supports, green/orange seam), and authors paint with
Bambu-faithful tools (`lib/supportPaint.ts` + `lib/trianglePaintTree.ts`): sphere and
circle (view-ray cylinder) brushes that grow from the hit triangle over shared edges
and split partially covered triangles to `min(radius/5, 0.2mm)` edges, swept along the
stroke between pointer samples so a fast drag paints a continuous band rather than a row
of dabs (BambuStudio's interpolated positions plus its `DoublePointCursor` capsules; see
the plugin guide for the rules that come with it), smart fill
(flood across edges while neighbouring normals stay within an angle limit), and on the
colour channel single-triangle painting, same-state bucket fill, and a height-range
band (split crisply at the world-z planes). Brush options mirror Bambu's: edge
detection (colour brushes stop at sharp edges) and on-overhangs-only for support
painting (world-normal gate that also blocks propagation). `brimEars` carries per-object manual brim
ears (object-local points + radius), written wholesale to Bambu's
`Metadata/brim_ear_points.txt` (objects referenced by 1-based root-resource ordinal);
`readSceneManifest` parses the sidecar back onto scene instances so reopened
projects keep their ears. `heightRanges` is the same shape one level along: per-object Z bands
(object space, z=0 at the model's underside, `[minZ, maxZ)`) with the process settings each band
overrides, written wholesale to `Metadata/layer_config_ranges.xml` by the same 1-based ordinal and
parsed back the same way. An authored ranges file SKIPS the ordinal remap that carries an untouched
one through, since it already speaks the saved ordinals. Every band must name a `layer_height`:
BambuStudio reads that key without checking it exists. `layerHeightProfiles` is the free-form
sibling: a per-object curve of alternating z/height pairs written to
`Metadata/layer_heights_profile.txt`, generated by the adaptive pass, smoothing, or the thickness-bar
brush (`three-mf/layer-height-adaptive.ts`). It TAKES PRECEDENCE over `heightRanges`' layer heights,
so both editor surfaces warn when an object carries both. `filamentChanges` and `pauses` carry per-plate layer-based
filament changes and layer pauses (ToolChange / PausePrint entries in
`Metadata/custom_gcode_per_layer.xml`, both keyed by the target layer's `top_z` in mm:
the slicer re-snaps to the nearest layer at slice time, BambuStudio semantics); the
writer replaces only the listed plates' entries of the edited type while preserving
the other entry types and untouched plates, and the scene response seeds the editor's
per-plate lists. The read-only G-code preview maps those baked heights onto the actual parsed
layers and marks pauses and filament changes beside its layer slider, so adaptive layers do not
need a second height-to-index rule. Preserved entries are remapped from each plate's source index to its
saved index during a reorder or delete; the positional `wipe_tower_x` and
`wipe_tower_y` arrays follow the same mapping. Otherwise a pause or prime tower remains
at the old index and silently attaches to whichever plate takes that number.
The prepare-print dialog edits the same entries WITHOUT a
`SceneEdit`: the shared 3MF index surfaces each plate's baked changes/pauses, the
dialog's edits ride `createSlicingJob`'s top-level `filamentChanges`/`pauses`
(same replace-per-plate schemas; ignored when a `sceneEdit` is present, which carries
its own), and the API merges them into the slice input via the object-customization
rewrite: a slice-only edit that never touches the library file.
`addedParts` carries new volumes added INSIDE models (BambuStudio's "Add part" plus
the helper volumes: negative parts, modifiers, support blockers/enforcers): each
references its own mesh as `meshImportId` (a staged import, whether a generated
primitive or a loaded model file) plus an object-local 12-number matrix; the writer
injects the mesh as a new object resource, references it as a `<component>` of the
host root object, and adds a `<part subtype="...">` to the host's
`model_settings.config` entry. **The host is `objectId` XOR `importId`**: an
in-project object, or a staged import for a part added to a model the user has not
saved yet, resolved through the same `importIdToObjectId` map that places the import
itself (so `applyAddedParts` must run after the imports are injected). A part whose
subtype carries a filament (`threeMfPartSubtypeCarriesFilament`: normal parts and
modifiers) also ships `filamentId`, written as the part's `extruder` metadata.
Without it an added printed part would silently print in filament 1. Modifier
parts may carry per-volume process overrides (`settings`, edited via the same
restricted-catalog ProcessSettingsDialog as per-object overrides), written as
`<metadata key value/>` entries inside the part block, exactly how BambuStudio
persists ModelVolume config, so the slicer applies them inside the volume.

A part authored by a TOOL also carries what it was MADE FROM, so it reopens editable
rather than as anonymous solids: `textInfo` for the text tool (BambuStudio's
`<text_info/>`), and `svgPart` for the SVG tool (our `<printstream_svg/>`), with
`bambuShape` (Studio's `<BambuStudioShape/>`) alongside the latter only when the
import produced a SINGLE part. That element describes a whole artwork, so one on each
of N split parts would tell Studio every mark is the entire drawing. The codecs and the
rules live in one place, `@printstream/shared/three-mf` `svg-shape.ts` and
`text-info.ts`. Neither SVG record stores the shapes themselves: both name a
`3D/<name>.svg` archive entry, whose bytes ride the edit as `SceneEdit.svgSources` and
which both readers re-parse on open, so an edit naming an entry nobody wrote produces
parts that are exactly as un-editable as ones with no record at all. `svgSources` emits
only entries a surviving part still references, and each `entryPath` is constrained to
`3D/<name>.svg` at the wire boundary: the bake writes it verbatim as an archive entry
and both writers key entries last-wins, so an unconstrained value could replace the
model document. Artwork is capped per file AND across the request, because the markup
rides every subsequent save and the transport rejects an oversized body before
validation runs, which would otherwise break save and slice alike with nothing naming
the SVG. Hosts
carrying an inline mesh are first wrapped (mesh moves to its own object behind an
identity component) so 3MF's mesh-XOR-components rule holds, the normal path for a
freshly baked import host. Painting and brim ears work on unsaved imports too: they
ride their own seams (`importPaint`, `importBrimEars`, `importHeightRanges`,
`importLayerHeightProfiles`, and `repairedImportIds` for mesh repair) keyed by import id rather than by a baked `object_id`, so a staged import, a
Cut/Split half, or an independent copy can be painted before the project has ever been
saved. The rule that forces this shape: no editor feature may require a save first, so a
per-object or per-part seam addresses the model by its editor-side identity and resolves
that to a real object id server-side at bake time.
A SESSION-ADDED volume paints through that same `importPaint` seam and needed no seam of
its own: its mesh IS a single-solid `part` import, so its paint is solid 0 of that import
and the bake already writes it through `renderImportedMeshObjectXml`. Only the client had
to learn: the `supportPaintPart` tag is what makes a mesh a raycast candidate at all, so
an untagged volume was not merely unpaintable, the brush passed through it onto the body
behind.
A 3MF **import** carries its volume types in: `three-mf-mesh-extract.ts` keeps helper volumes as
parts with their raw `subtype` (BambuStudio's "Import Object" is `LoadStrategy::LoadModel`, which
loads a 3MF's ModelVolumes whole and applies each type unconditionally; only the CONFIG is
dropped), the staged import records it per solid, and the bake writes it back unless
`importPartTypes` overrides. Helper volumes are kept OUT of the import's merged mesh and out of
its re-centring, since those drive bounds, the thumbnail, and where the import rests. A helper
volume never receives an `extruder`, so it cannot inherit the object's material.
`objectClones` carries INDEPENDENT object copies: BambuStudio's Ctrl+C/V
(`Model::add_object(*src_object)`), as opposed to placing another instance against the same
`objectId`, which is its toolbar "+" (`increase_instances`) and stays fully linked. A copy is
addressed throughout the edit by a NEGATIVE placeholder object id; a pre-pass
(shared `three-mf/object-clone.ts`) deep-copies the source object's XML, its `model_settings` entry, and
its `/3D/Objects` mesh sub-model into fresh ids, then rewrites the whole edit so every placeholder
and every SOURCE component id becomes the copy's real id. Running it first is what let every other
seam stay clone-agnostic. The mesh sub-model must be copied, not shared: paint and mesh repair are
applied per (ZIP entry, object id), so a shared mesh would make painting the copy repaint its source.
`importPartTransforms` is the import counterpart of `partTransforms`: a multi-solid import's solids
can be moved with the part gizmo before the project is ever saved, keyed by import + 0-based solid
index because an unsaved import has no baked 3MF part ids. It is applied as that solid's
`<component transform>` while the import bakes into one object; untouched solids stay at identity,
since an import's per-solid meshes already share assembly space.
`partTypeChanges` / `importPartTypes` carry BambuStudio's "Change type" (normal /
negative / modifier / support blocker / enforcer) on existing parts: the first keys by
objectId+partIndex (baked parts, applied by rewriting the Nth `<part>`'s `subtype`
attribute), the second by importId+solid index (unsaved multi-solid imports, whose parts
are baked with the chosen subtype instead of `normal_part`). Retyped parts render as
translucent volumes and per-part process overrides apply inside them, exactly like
added modifier volumes.

`partTransforms` carries part-placement edits (moving / rotating / scaling a BAKED part
inside its object, e.g. repositioning a support blocker after a save): keyed by
objectId+partIndex with the part's new object-local 12-number matrix. The writer
rewrites the part's `<component transform>` (the placement BambuStudio and the CLI
slicer actually load into the volume, verified against the BambuStudio reader:
`model_settings`'s `matrix` metadata only feeds `volume->source.transform`) and
mirrors the `matrix` metadata (row-major 4x4) when present so a later BambuStudio
re-save doesn't compound a stale source record. Placement is geometry-level, shared by
every placed instance of the object.

`removedParts` / `importRemovedParts` carry per-volume DELETE: the first keys by
objectId+partIndex (dropping the Nth `<component>` from the model and the Nth `<part>`
from `model_settings.config`), the second by importId+solid index (filtering a
multi-solid import's staged solids before they are baked). It is the only SUBTRACTIVE
part seam, and it has to exist because none of the others can express a removal:
`SceneEdit.instances` is a COMPLETE list, so omitting an instance deletes the object and
the unreferenced-object sweep takes its geometry, but parts live only in the base file's
object XML and are addressed by ordinal, so a part's absence from an edit means "leave it
alone". Three rules, all of which fail silently rather than loudly. Removals are applied
LAST, after every other part-scoped seam, because they all address BASE-file ordinals and
removing first would shift each edit onto a neighbouring volume. The client never
renumbers the survivors either, which is what keeps those ordinals meaningful. And an
import's surviving solids are filtered by SOURCE index, with the multi-part path chosen
on the ORIGINAL solid count, since the single-mesh fallback is the MERGED mesh and would
reinstate the geometry just deleted. An object's last printed part cannot be removed;
deleting the object is the action for that.

`removedObjectBodies` is the third removal, and it exists because the two above cannot
express it: an object whose geometry sits on an inline `<mesh>` has no `<part>` entry to
omit. The bake CREATES one while attaching added parts (`applyAddedParts` moves the mesh
into its own object as component 0 and re-keys the host's own entry onto it), so "remove
ordinal 0" names something that does not exist until mid-bake, and `importRemovedParts`
cannot stand in because it filters SOURCE SOLIDS and no-ops for the single-solid imports
(a primitive, an STL, a cut half) this is mostly about. Flagged instead, so the component
is never created: the object is written with its added parts as its whole component list
and they keep their OWN names. Keyed `objectId` XOR `importId`, like `addedParts`, because
the host may never have been saved. Without it the editor had to promote a volume into the
body, and a promoted body is named after the OBJECT, so the same delete produced
`["Cube","Part"]` before a save and `["Part","Part"]` after one. That is the general lesson
rather than a detail of this seam: a difference that only appears one save later is still a
save changing what the user sees, so the fix belongs in what gets WRITTEN.

**Per-plate settings ride the plate, and the global rides the edit.** `SceneEditPlate` carries the
plate's OWN bed type (`plateType`), `printSequence`, `spiralMode` and `locked`, while the
project-global bed type is `SceneEdit.plateType` at the top level, written as `curr_bed_type`. The
engine applies a plate's config OVER the project's (`BambuStudio.cpp:6897` does
`new_print_config.apply(*part_plate->config())`), so these genuinely change what a plate prints, not
just what it looks like. Three rules. The overrides are TRI-STATE: `undefined` means the edit does
not mention the key and the source file's own value is carried, `null` means the user chose "same as
global" so nothing is written and the carry is suppressed, and collapsing the two puts the source's
value straight back over the user's choice. The top-level `plateType` is also the DISCRIMINATOR that
lets the bake author per-plate bed types at all: a client from before this stamped the global onto
every plate, so without it those values are read as the global rather than as N overrides that would
then outlive the user's next change to it. And `spiral_mode` is written `true`/`false`, which is
what BambuStudio writes as well: its `spiral_mode` line streams a bare `getBool()`
(`bbs_3mf.cpp:8376`), but `std::boolalpha` is set on that same stream by the `locked` line above it
(`:8334`) and is sticky, so it emits `true` and its boolalpha reader (`:4652`) takes it back. Writing
`1` would not round-trip; our parser accepts both spellings defensively. The policy lives in `three-mf/plate-metadata.ts`
(`authoredPlateMetadata` writes, `preservedPlateMetadata` carries what the edit does not author);
the UI is the plate strip's "Plate settings" menu item, badged with the plate's override count (on the kebab and on the row) so a divergence is visible without opening anything.

That dialog also carries BambuStudio's by-object skirt-collision warning (`Plater.cpp:26005`), and
the rule is `plateSkirtCollisionRisk` in `process-settings.ts` rather than inline because it is easy
to get wrong in two ways. It tests the plate's EFFECTIVE sequence, so a plate left on "same as
global" over a by-object project warns exactly as an explicitly by-object plate does; reading only
the plate's own value drops the commonest case, since a plate inherits by default. And the config it
tests is the resolved preset with the SESSION's project-wide overrides laid over it, because
switching the project to by-object this session is the likeliest way to reach the warning at all.
The skirt half of the condition is shared with the process tab's own copy of the test
(`skirtCanCollideWithByObjectPrinting`), where only the sequence source genuinely differs. It is
advisory here and auto-applied there (`ConfigManipulation.cpp:733` resets `skirt_height` to 1),
faithfully: `skirt_height` is project-wide, so a dialog scoped to one plate must not rewrite it. An
unresolved config warns about nothing rather than guessing.

## Linked copies printed by object

Bambu Studio from 2.4.0.70 (and every build we ship) mishandles LINKED copies (several instances of
one object) when a plate prints by object, and says nothing about it. The engine merges instances of
one object whose transforms match once XY is zeroed into one print object (`PrintApply.cpp`
`print_objects_from_model_object`). With exactly one print object on the plate, `is_sequential_print()`
is false and every copy prints together, layer by layer, under a G-code header that still says
"by object". With more than one, from 2.6.0.51 the sequential export loop skips any instance whose
print object equals the previous one's (`GCode.cpp`, `if(object == prev_object) continue;`), so the
second and later consecutive copies are LEFT OUT of the G-code. Copies at a different rotation, scale
or height are separate print objects and print correctly. Both were confirmed by slicing on
2.8.2.61 (a production print came out interleaved; a mixed test plate lost its second copy).

The rule and the verified version lists live once in `three-mf/by-object-linked-copies.ts`. Two
surfaces ask it. Before slicing, the editor flags the active plate in its viewport issue sheet with a
one-click "Make copies independent", and the plate settings dialog repeats it. At slice time,
`apps/api/src/lib/slice-input-warnings.ts` reads the FINAL engine input (after every authoring step,
because on the legacy path the loaded preset decides the sequence) and attaches the sentences to
`SlicingMetadata.warnings`, which `SliceEstimates` shows above every slice result and the slice cache
replays with the output. An engine not on the list warns about nothing, and
`by-object-linked-copy-classification.test.ts` fails when a vendored Bambu Studio build is not
classified, so a new engine cannot silently switch the warning off. Re-check the tag's source and add
it to the defect list, or to the unaffected list once Bambu fixes it.

## Sidebar order is data, and both halves are portable

Objects and parts drag to reorder in the sidebar (BambuStudio's `ObjectList` drag), through the
shared `hooks/useListReorderDrag.ts` + `lib/listReorder.ts` that the plate strip and the materials
list already use. Rows are GROUPED and a drag cannot cross groups, which is what enforces "a volume
never leaves its object". Neither order is a view preference: both are written into the file in the
form other software already reads.

**Object order rides the BUILD ITEMS, and needs no dedicated field.** BambuStudio builds its object
list by walking `<build><item>` and creating one `ModelObject` the first time an id appears
(`bbs_3mf.cpp` `_create_object_instance`); a later item for the same id only adds an instance. So the
item order IS the displayed order, and since `renderArrangedBuildItems` emits items grouped by object
in `SceneEdit.instances` order, the sidebar order lands in the file directly. **Object ids are never
renumbered.** An earlier attempt at this permuted object ids to make them ascend in sidebar order and
was reverted (issue #73), on the belief that BambuStudio rebuilt its list from an id-ordered map.
That was a misreading: `IdToModelObjectMap` maps id to an INDEX into `m_model->objects`, and it is
that vector, built in build-item order, which the list walks. Verified against the real thing, since
Studio's own exporter correlates the two and its files therefore cannot tell the readings apart: a
137-object customer project whose item, resource and id orders all differ came back from the
BambuStudio 2.7.1 CLI in the input's ITEM order, all 137. Not renumbering is what makes this cheap:
every id-keyed structure in the live session stays valid, so none of the re-keying the revert warned
about is needed.

Three consequences that are easy to miss. The unit an order can address is the OBJECT, not the row:
a linked copy is one entry in BambuStudio's list, so a drag carries every instance of its object,
and the editor lays instances out grouped by object (`groupPlateInstancesByObject`) so the sidebar
shows what the file will contain. The order is PROJECT-wide, not per plate (`projectObjectOrder`,
`moveObjectBefore` takes the whole `EditorState`): the bake flattens every plate into one build
section, so an object placed on two plates cannot sit third on one and first on the other, and a
per-plate order silently lost the drag on the second plate the next time the project was opened.
And `<model_instance>` is written through the SAME grouping as the build items, because BambuStudio
ignores that order (it reads the blocks into a map keyed by object id) while OUR scene parser seeds
the sidebar from it: writing it ungrouped reopened a saved project with an object's copies split
around another object.

**Part order rides `partOrder` / `importPartOrder`**, each entry the object's complete desired
sequence of BASE ordinals. Ordinals, not `componentObjectId`: that is the MESH id, and BambuStudio
writes one id for every volume sharing a mesh, so an object can hold four parts a mesh-id order
cannot tell apart. The order carries slicing meaning (the engine requires the first volume to be a
normal part), which is why it is persisted rather than kept as a UI preference. It is applied in the
SAME pass as `removedParts` (`applyPartLayout`, resolving both through `resolvePartLayout`) because
neither can run after the other: both address base ordinals, so reordering first moves the ordinals a
removal names and removing first moves the ordinals an order names. **The model's `<component>` list
is the volume list and `model_settings` follows it**, so the two documents share ONE layout:
BambuStudio's `_generate_volumes_new` loops over an object's components and looks each one's `<part>`
metadata up positionally, guarded by an id check, falling back to an id search and then to defaults.
A `<part>` list of a different length is therefore not a positional mirror and is left alone -- one
that matches no component is never read, while a permuted one puts a name, subtype and extruder on
the wrong volume.

**A part-scoped WRITE resolves its ordinal the way BambuStudio resolves a read**, through
`resolvePartBlockIndex`: positional, guarded by an id check, then a linear id search, then nothing.
The ordinal is a position in the `<component>` list (that is the list the scene parser walks when it
mints them, pairing each component with its `<part>` metadata by mesh id), so a writer that indexed
`<part>` positionally was assuming the two lists mirror each other. They usually do, and nothing
asserted it: a file where they do not, a foreign export, or an object left un-permuted by the
length guard above, silently landed every per-part material, subtype, override and matrix on the
wrong volume, and each later save re-applied the same skew. Positional has to win where it AGREES,
which is why the id check comes first: BambuStudio writes one id for every volume sharing a mesh
(`m_share_mesh`), so an id-first lookup would collapse all of them onto the first. A volume no
`<part>` describes is SKIPPED rather than written onto an unrelated block, which is what the engine
already does with such a file (it reads that volume with default settings). The client prunes a removed ordinal out of the recorded order for the same reason
Studio never has the problem: `ModelObject::volumes` IS the order, so a delete erases from it, and
"reorder then delete" and "delete then reorder" have to reach one payload rather than two. A PARTIAL order shuffles only the
ordinals it names, through the slots they already occupy, so it can never drop a volume; that is the
normal shape whenever a removal is also pending, not just a stale-edit defence, because a removed
part is already gone from the client's part list and so is absent from the order it records.

**Which BASE those ordinals are counted over is PINNED, and a slice must send the pin exactly as a
save does.** A `SceneEdit` is a diff against the bytes the editor session OPENED, and the session
never renumbers its ordinals, so every bake of that edit has to read those same bytes. The pin is
`contentBase` (`apps/web/src/plugins/model-studio/lib/contentBasePin.ts`, resolved server-side by
`apps/api/src/lib/library-content-base.ts`), and it may move exactly ONCE, from "that file's head"
to the durable version id the first save archives, which is the same bytes under a name that will
not move again. The save has always sent it. The SLICE did not, and instead named only
`sourceFileId`, whose head is the session's own latest save: so slicing after saving in one session
re-applied an edit the save had already baked in. Most of the edit is idempotent and survived that,
but `partOrder` and `removedParts` are not, and a re-applied reorder permuted an object's volumes
while the per-part `extruder` values stayed on their old positions. Parts silently traded materials,
and a two-colour plate printed with the colours swapped. Both paths now resolve their base through
one function, so they cannot diverge again; a pin that no longer resolves is a hard error rather
than a quiet fall back to the head, because falling back is the corruption.

`meshReplacements` carries BambuStudio "Replace with…" swaps: each `{objectId, importId}`
records that an in-project object's mesh was replaced by a staged import. The replaced
object's placed instances reference the import (so the original object drops out of the
bake via the same unreferenced-object sweep as Cut/Split), but its **identity is retained**
for the slicer. `buildEditedThreeMf` returns `replacedObjectIds` (each original objectId →
the baked object_id its import landed on); the slicer uses that to re-key the object's
**per-object process overrides** onto the replacement before slicing. Those overrides are
NOT part of `SceneEdit`: they ride the slice request's `objectProcessOverrides` (keyed by
Bambu object_id). The editor-arranged path now applies them via `createObjectCustomizedThreeMf`
after the bake (previously skipped whenever a `sceneEdit` was present); the original object's
name also travels onto the replacement via `objectNames` (importId-keyed).

`partMeshReplacements` is the volume-level counterpart. Each entry addresses a host object and its
base part ordinal plus a staged mesh import. The bake replaces only that component mesh payload, so
the host component, part block, list position, subtype, name, settings and transform remain intact.
`importPartMeshReplacements` applies the same rule to a multi-solid import before its first save.
This seam is used by Simplify; a part simplification must not be represented as remove-plus-add,
because that changes the volume's identity and moves it to the end of the object.

`repairedObjectIds` carries BambuStudio's per-object "fix model": each entry is an in-project
object the user right-clicked → **Repair mesh** in the editor. Unlike `meshReplacements`, this is
NOT a geometry swap. `buildEditedThreeMf` resolves each marked root object to the entries that
actually carry its meshes (a Bambu project keeps each object's mesh in its own
`3D/Objects/*.model`) and runs the shared `three-mf/mesh-repair` **in place** on just those meshes: a
nearby-vertex weld (closing sub-tolerance cracks) plus degenerate/duplicate facet pruning, the
admesh pass BambuStudio applies to STL imports but skips for a 3MF's triangles. In place is the
whole point: it preserves the object's per-triangle paint and its part volumes, which rebuilding
the geometry would destroy. For the same reason the bake applies **paint before repair** (repair
carries each triangle's attributes through while welding/dropping, so painting first rides through
it; painting after would index triangles repair removed). Marking is the entire client-side edit,
repair is visually a no-op, and nothing repairs automatically: slicing never silently alters
geometry.

**Imported-object 3MF structure (Production Extension).** When the base project uses the 3MF
Production Extension (`requiredextensions="p"`, what BambuStudio writes), the bake emits every
injected `<object>`/`<component>`/build `<item>` with a `p:UUID`, and a multi-solid import's solids
are written to a **separate `3D/Objects/printstream_object_<id>.model` sub-model** referenced by
`p:path` from a small root `<components>` assembly object (declared in `3D/_rels/3dmodel.model.rels`).
This mirrors BambuStudio's own split-model layout, and both parts are load-bearing: BambuStudio's
**GUI** rejects a saved import that is inline-in-root or UUID-less with "The file does not contain any
geometry data" (the CLI tolerates it, which is why it only shows up on GUI open), and per-object part
files let the editor fetch/parse only the objects a plate shows instead of the whole root model.
`readSceneManifest` resolves `p:path` sub-models, so save→reopen re-hydrates the assembly's solids as
its parts. Projects WITHOUT the production extension (fresh/core 3MFs) keep the simpler inline-mesh
form (no UUIDs needed: the GUI accepts inline geometry in a non-production document).

The process-settings catalog behind those dialogs
(`packages/shared/src/generated/process-settings.generated.ts`) is generated,
not hand-edited, by `scripts/dev/generate-process-settings.mjs`, which
transcribes the page/group layout and option metadata from a BambuStudio
source checkout (`--src <bambustudio-src>`). Re-run it when bumping the
BambuStudio pin.

Each option carries BambuStudio's mode tier (`simple`/`advanced`/`develop`). The
editor always shows the advanced superset (simple + advanced) and hides the
`develop`-tier options unless **developer slicer settings** is on. That preference
follows the general-settings shape: a workspace-wide shared default persisted in
`GeneralSettings.slicerDeveloperMode` (via `/api/settings`) plus an optional
per-device localStorage override, both edited from the **editor settings dialog**
(`components/settings/SlicerDeveloperModeCard.tsx`, rendered by
`components/library/EditorSettingsDialog.tsx`). It sits there rather than in Settings
because it decides what the editor's own process-settings dialog shows; the Settings >
Slicing page held nothing else and is gone. The card is not gated on `canManageSettings`
(it carries that gate itself: shared default read-only without the capability, per-device
override personal) and the public editor omits it, having no workspace to read a shared
default from. The editor reads the effective
value through `useEffectiveSlicerDeveloperMode` (`apps/web/src/lib/slicerDeveloperMode.ts`);
the tier gate is `isProcessOptionVisibleInMode` in
`packages/shared/src/process-settings.ts`. Revealed options still obey the usual
conditional visibility rules.

### One dialog shell, three catalogs

The process, filament and machine editors share their chrome: title, search, "Changed only",
the page tabs with their modified emphasis and per-page counts, the grouped body, and the
footer's Reset all / Cancel / Update preset / Save as preset / Apply. That lives in
`components/settings/SettingsCatalogDialog.tsx` (with `SettingsCatalogLineRow.tsx` for a line
and `catalogDialogFilter.ts` for the pure "is this key on screen" rules). Each dialog supplies a
`SettingsCatalogAdapter` (`components/settings/settingsCatalogAdapter.ts`) describing only what
it alone knows: how to read and write a value, and what counts as changed.

The split is deliberate. The three value spaces are genuinely different (the process dialog runs
a conditional field-state engine and a per-object override mode, the filament dialog edits element
0 of per-variant vectors and broadcasts back, the machine dialog edits one vector column per
extruder), but the chrome around them is not, and while it was copied per dialog it drifted: one
footer wrapped on a phone and one did not, one counted tab matches under "Changed only" and one
only under the search box, and the same button was called a preset in one and a profile in the
other. Add a fourth catalog by writing an adapter, never by copying the shell.

Two surfaces sit ACROSS the three catalogs rather than inside one, and both are deliberately
read-only finders that hand off to the dialogs above rather than editing anything themselves.
`components/settings/settingsSearch.ts` + `SettingsSearchDialog.tsx` search all three catalogs from
one box (label, key and BambuStudio's description, ranked so the option actually named after the
query beats the descriptions mentioning it) and open the owning dialog with the key seeded as its
search text via `SettingsCatalogDialog`'s `initialQuery`. `components/settings/presetDiff.ts` +
`slicing-presets/ComparePresetsDialog.tsx` diff two presets of one kind side by side. Both exist
because BambuStudio has them and both beat it on a structural point: its searcher indexes as a side
effect of building widgets, so an option never rendered is unfindable and its `opt_key` matching is
commented out entirely, and its diff silently DROPS keys its searcher does not know, which lets the
surface imply two presets match when they do not (ours counts and reports them). The diff compares
through `processConfigValuesEqual` WITH the catalog option, never `===` on the serialized strings,
because BambuStudio writes one value several ways depending on where it landed and string equality
invents differences that are not there.

Custom presets also export as a BambuStudio bundle. `packages/shared/src/slicing-preset-bundle.ts`
owns the layout and the `bundle_structure.json` manifest (the archive `.bbscfg` / `.bbsflmt` shape
from `CreatePresetsDialog.cpp:4061-4150`); only the zipping is per-surface, mirroring how
`PresetArchiveReader` splits the import side. A filament-only selection is a filament bundle and
anything else is a printer bundle, because a filament bundle's manifest has no field that can name a
machine or process preset. BUILTINS are refused: their content belongs to the slicer image, so a
copy would silently stop tracking the engine it came from. Note the manifest is descriptive rather
than load-bearing, since BambuStudio's own importer skips it and imports every other JSON by base
name (`PresetBundle.cpp:1069-1090`), which is exactly how our two readers drifted, one skipping it
and one parsing it as a preset, so a genuine `.bbscfg` imported into a workspace and threw in the
public editor. `isPresetArchivePresetEntry` is now the one rule both use.

### Machine (printer) presets are edited by column, not by element 0

`MachineSettingsDialog` is the printer editor, reached two ways: the slicing-preset manager's
Printer tab, and the gear beside the **Preset** row in the slice sidebar's Printer section (which
names the machine preset that Model + Nozzle + Flow resolved to; see
`lib/machineTargetResolution.ts`). The sidebar mounts it itself rather than delegating to its host
the way the process and material dialogs do, because it edits a stored preset and returns nothing
for a host to merge; the host only answers `canEditPrinterPreset`, which the public editor sets
false. The all-kinds **Manage presets** button sits in that sidebar's *Slicer* header, the one
heading whose scope is the whole panel.

It has no project branch: a 3MF embeds its filament and process settings but only *names* its
printer, so a machine preset is always an installed one: no `sourceFileId`, no baked overrides, and
no Apply (it runs at `applyScope: 'preset'`). Its base config comes from
`POST /api/slicing/profiles/resolve-machine`, which also returns the parent preset as `baseConfig`
when the preset declares `inherits`.

Over half the machine catalog's 77 options are vectors, and **their elements are indexed by
different things per page**, which is why `machineColumnsForPage`
(`packages/shared/src/machine-settings.ts`) is page-driven rather than a property of the option:

- **Extruder page**: one element per extruder, counted from `nozzle_diameter`'s length exactly as
  `TabPrinter::build_unregular_pages` does. Labelled "Extruder 1"/"Extruder 2"; a single-extruder
  machine gets one unlabelled column, matching BambuStudio's unnumbered "Extruder" page.
- **Motion ability page**: element 0 is Normal mode and element 1 is **Silent** mode, *not*
  extruders (`build_kinematics_page` appends index 1 only behind `m_use_silent_mode`, i.e.
  `silent_mode`). Treating these as extruder columns is the easy mistake.
- **Everywhere else**: element 0 only. `nozzle_type` is a vector but its Basic information line is
  an `append_single_option_line` with no index, so BambuStudio shows the first element alone.

Collapsing a vector to element 0 (what `createProcessConfigAccessor` does, and therefore what the
process dialog does) would silently edit extruder 1 of an H2D and leave extruder 2 unreachable.

A save writes the **full resolved config** through `buildMachinePresetConfig`, laying the values the
user changed over it. The generated catalog still owns ordinary printer settings; the focused
`MachineBuildVolumeDialog` owns BambuStudio's rectangular printable area, G-code origin and maximum
height, with the parse/validation/serialization contract in
`packages/shared/src/machine-build-volume.ts`. BambuStudio 2.7's circular and arbitrary-shape tabs
are disabled, so we do not offer shapes its own Create Printer flow hides. A non-rectangular source
is shown by its bounds and requires an explicit Apply that warns it will become a rectangle.
Changing the G-code origin translates `bed_exclude_area`, `bed_heat_soak_area` and
`wrapping_exclude_area` by the same delta so those hardware regions stay fixed relative to the
physical bed. Profiles with `extruder_printable_area` or `extruder_printable_height` are view-only
for build volume: a single global rectangle cannot safely replace two different toolhead reach
limits, so the editor stays disabled until it can author the whole constraint set together.

Other bespoke values remain pass-through, notably model/variant identity. Custom bed models and
textures have an additional portability contract: `bed_custom_model` / `bed_custom_texture` retain
the BambuStudio-compatible display name, while namespaced `printstream_bed_*` fields carry bounded
base64 bytes inside the machine preset. `MachineBuildVolumeDialog` accepts an STL model and PNG or
SVG texture, each up to 1 MB, only while editing a stored preset. Project and one-off slice override
dialogs omit those controls so binary assets never inflate a project 3MF. The API removes the
base64 payloads from the JSON manifest and streams their raw bytes ahead of the source 3MF; the
slicer restores them in memory, then `materializeProfileFile` writes them into the task-local
profile directory, replaces the two standard values with absolute paths, and strips the PrintStream
payload fields before the engine reads the resolved config. The workspace bed-model and texture
routes also serve the selected preset's assets to the editor viewport. A BambuStudio import that
contains only host paths remains labelled path-only and is preserved until explicitly replaced or
removed. Starting each save from the full resolved config keeps every untouched value alive rather
than quietly rebuilding the preset around a different bed.

### Global process settings persist through the editor's save

Global (project-wide) process edits made in the editor persist into the saved 3MF,
not just a one-off slice. The dialog is owned by the host `SliceFileModal` and writes
the shared slice controller, so, like the filament-settings dialog's `materialEditListenerRef`,
the controller exposes a `settingsEditListenerRef` the editor points at
`recordMaterialsHistory`; the modal fires it **before** a profile switch / overrides
apply, so the edit lands in undo history and lights Save. On save, `useEditorSave` sends
the controller's `processSettingOverrides` as `SaveArrangedThreeMf.processSettingOverrides`;
`buildEditedThreeMf` merges them into `project_settings.config` via
`applyGlobalProcessOverrides` (verbatim, mirroring the slicer's own
`applyProcessSettingOverrides`). Deliberately routed through a `buildEditedThreeMf`
option rather than the `SceneEdit` contract so the slice path, which applies these via
the slice request instead, is untouched. On reopen the baked config becomes the
baseline, so the override map resets to empty (no phantom "modified" marker).

### The project's own machine settings (a modified printer, scoped to one project)

The machine twin of the section above, and it exists because a 3MF genuinely embeds its machine
VALUES: `project_settings.config` carries the full machine block `retargetProjectSettingsToMachine`
writes (bed, nozzle, extruder topology, machine gcode, limits), not merely the printer's NAME. So
"modified versus the preset, saved in this project" is representable for a printer exactly as it is
for a process, with no new file format. `MachineSettingsDialog` runs at `applyScope: 'project'` in
the editor (`'slice'` in prepare-print, `'preset'` on the settings page) and emits the diff against
the resolved preset as `machineSettingOverrides`.

Six rules, five of which fail silently when broken:

- **Applied AFTER the machine step, always.** Overrides and the resolved preset write the SAME keys,
  so any earlier position lets the preset overwrite the user's values. The api applies them as the
  last machine-domain pass of the save (`applyMachineOverridesToProject`) and inside
  `authorSliceSettingsIntoProject` for a slice, which `slicing-jobs.ts` runs after the machine step;
  the browser host carries them on `MachineRetargetPlan.machineSettingOverrides`.
- **`--load-settings` presets WIN over the project's embedded values**, so the override is also baked
  into the machine preset file the CLI loads (`apps/slicer/src/index.ts`), not just into the 3MF.
  Without it an edited printer is reverted to stock at slice time.
- **A topology change re-derives the flush sizing.** An override may legitimately change
  `nozzle_diameter`, and with it the extruder count, so `applyMachineSettingOverrides` re-runs
  `repairFlushVolumesMatrix` / `repairFlushMultiplier` (an undersized matrix segfaults the engine at
  exit 139; a stale `flush_multiplier` fails its size check at exit 156).
- **Written into BambuStudio's OWN record, at `filament_count + 1`.** `applyMachineSettingOverrides`
  records the keys it wrote in `different_settings_to_system`'s MACHINE slot, which is what makes
  the file reopen as the user's own edit rather than as drift. That slot is found from the FILAMENT
  COUNT and never from the array's length: the engine resizes `different_settings_to_system` and its
  twin `inherits_group` to `filament_count + 2` INDEPENDENTLY and reads the printer slot at
  `filament_count + 1` (`BambuStudio.cpp:3200-3215`, `PresetBundle.cpp:1383,3885`), so on a project
  whose two arrays disagree (which the Repair stage routinely leaves, since it fixes one and not the
  other) `length - 1` lands in a FILAMENT slot. Both arrays are owned by
  `packages/shared/src/three-mf-project-config.ts` and `parallel-preset-record.guard.test.ts` fails
  the build on a new hand-rolled writer; it found one the day it was added.
- **An EMPTY override map means "reset them all", not "nothing to do".** The three gates between the
  dialog and the file (`useEditorSave`'s collector, the save route, the applier) each dropped an
  empty map as a no-op, so clearing an override saved successfully and the next open brought it
  back. A key the user reset is also put back to the preset's VALUE, not merely un-recorded (the
  engine reads the value), and stays recorded when there is no preset to restore it from, rather
  than leaving the file claiming one thing while slicing another.
- **Read back from BambuStudio's OWN record, never from a value diff.** On reopen the overrides are
  re-hydrated by `POST /api/slicing/profiles/resolve-machine` with a `sourceFileId`. The reading
  itself is `readMachineSettingOverrides`, which lives beside the writer in
  `packages/shared/src/machine-retarget.ts`: the two were a page apart in different workspaces and
  disagreed about the slot for a release, which is invisible from either side (the save succeeds,
  the file is well-formed, the override is simply gone). `machine-override-roundtrip.test.ts` drives
  the pair against each other across filament counts rather than asserting either alone. A value
  diff against the resolved preset is unusable and was measured as such on a real project: 44
  "overrides" of which essentially none were user edits, because `best_object_pos` serializes
  `0.3,0.5` in the project and `0.3x0.5` in the preset, every per-extruder and per-print-mode vector
  differs only in LENGTH while every value matches, and keys the preset does not define read as
  changes. Badging that count is a confident lie, and applying it writes 44 values into the project
  as though the user chose them. An ABSENT record means `{}`: unknown is not modified.

They belong to the printer preset they were made for and never transfer to another one, which is
Bambu Studio's rule (the printer tab's preset switch always sets `no_transfer`, so Studio offers only
Discard or Save). Carrying them once sent a P1P start G-code into an X2D slice, which never selected a
hotend, so the print ran on the wrong nozzle. On any other preset the editor applies them as none
(`lib/machineSettingOverrideScope.ts`, held by `useMachineSettingOverrides` for both hosts), the
panel says they are set aside (`machineOverridesSetAsideWarning`), and switching back or undoing the
switch restores them. The server answers a project's record only for its own printer preset
(`readMachineSettingOverrides`' `presetName`), so a lookup made after a switch cannot re-seed them.

### An editor-born project bakes from the editor state, not from its own last save

A project **created** in the editor (the "New 3MF" scaffold, or a fileless start) keeps its
instances **import-backed for the whole session**: nothing re-reads the file to turn a staged
import into an in-project object. Its saves therefore set
`SaveArrangedThreeMf.ignoreBaseContent`, which makes the API skip the base file's *bytes* while
still using it as the save **target** (name/folder/bridge; a `newVersion` save still lands on it).

Why it matters: without it, each save re-injects the staged imports on top of the previous save's
output, and the base's now-unreferenced component objects are left behind. The *placed* instance
stays correct (`SceneEdit.instances` is authoritative for what is on the plate), so this is
invisible in the scene, but a multi-solid import strands **one dead mesh object per solid per
save**, and a large STEP assembly bloats the file every time the user hits Save. Baking from the
editor state alone reproduces the first save's output byte-for-byte, so repeated saves are stable.
That stability is what lets the editor **adopt** the saved file in place (`savedFile` in
`useEditorSave`) and stay open, instead of re-mounting on it: a plain Save used to look like the
project had reloaded, because a new project has no Save-version path and fell through to Save-As.

The scaffold itself is a hidden throwaway: `LibraryCreateAction` hands the host an `onDiscard`,
which `LibraryView` fires from `closeSliceDialog`. Cleanup is therefore tied to a **clean dialog
close**: a killed tab or a refresh skips it, and `pruneHiddenLibraryFiles` sweeps the remainder
after `LIBRARY_TRANSIENT_RETENTION_DAYS`. Note the historical trap: re-opening the editor on a
saved file (`onSavedAs` → `openSliceForSavedFile` with no opts) **overwrites that cleanup ref with
null**, so before the adopt-in-place change every save of a new project orphaned its scaffold.

The flag is **only** for editor-born projects. A project opened from a real library file must keep
reading its base: `rewriteThreeMfEntries` copies every entry it has no transform for through
verbatim, preserving plate thumbnails, unknown `Auxiliaries/` folders, `[Content_Types].xml`, and
whatever a future BambuStudio adds. The five BambuStudio attachment folders are the deliberate
exception. They pass through untouched until the user applies the Project files and details dialog;
then `SceneEdit.projectAuxiliaries` is complete state, the bake replaces only those five folders and
`.thumbnails`, updates the root-model metadata, and retargets the cover relationships in
`_rels/.rels`. This distinction prevents an unread or newly introduced auxiliary folder from being
deleted while still making add, rename and delete ordinary dirty, undoable edits. A new-project
scaffold holds none of that: it is itself a from-null bake
of one plate and one default filament (`POST /api/editor/new-project`), both already modelled by
the editor state. A genuine **Save As** from an already-saved project still re-mounts on the new
file, deliberately: an older file stays behind, and re-reading is also what converts that
session's staged imports into in-project objects.

## Printability ("Printable" toggle)

Mirrors BambuStudio: a non-printable object is **greyed out** and **excluded from the
slice**, but **kept in the saved 3MF** so it can be re-enabled. It is an **editor-owned,
per-instance** property, *not* the slice dialog's per-plate object selection (which is
derived from the static baked index and does not follow editor moves).

Forward path:
- `EditorInstance.printable` (`lib/editorModel.ts`), default `true`, carried verbatim
  through moves/duplicates/undo. Drives the viewport dim (`setObjectPrintedStyle`) and the
  Objects-list toggle.
- `buildSceneEdit` emits `printable: false` only for skipped instances.
- `buildEditedThreeMf` (`three-mf-scene-builder.ts`) writes `printable="0"` on the build `<item>`:
  BambuStudio's native attribute, retained in the saved 3MF so the object can be re-enabled.

Round-trip (reopen): `readSceneManifest` parses `<item printable="0">` back onto the scene
instance (`parseRootBuildItemPrintable`), so the editor seeds `EditorInstance.printable`
and a reopened project keeps its greyed objects. This read path is **API-only**: the bridge
does not parse build items (the shared parser only builds the index); the scene is always
assembled by `three-mf-reader.ts` from a locally-resolved file.

### How `printable="0"` actually excludes an object from the slice

The BambuStudio **CLI ignores the build-item `printable` flag** when slicing (and ignores
`<model_instance>` removal: it re-derives plate membership from build-item geometry; physically
deleting objects corrupts the `<assemble>` cross-references). The only mechanism the engine honors
is the `--skip-objects "<identify_id,…>"` command-line flag, keyed on each instance's `identify_id`
(stored as `loaded_id` by the loader). So `printable="0"` is purely an **in-3MF marker of intent**;
the slicer service is what enforces it: before invoking the CLI, `apps/slicer/src/skip-objects.ts`
(`deriveSkipObjectIdentifyIds`) reads the build items marked `printable="0"`, maps each one to its
instance's `model_settings` `identify_id`, and appends `--skip-objects`.

Both exclusion surfaces ride this path. The **slice/print dialog's per-object selection**:
`createObjectCustomizedThreeMf` (`three-mf-output.ts`) marks the deselected objects `printable="0"`
on the target plate. The **editor's per-instance Printable toggle**: the bake writes `printable="0"`
on the skipped instances' build items. The `identify_id`s both need are guaranteed by the bake:
`renderArrangedModelSettingsPlates` (`three-mf-scene-builder.ts`) writes one on **every**
`model_instance`, preserving the source project's ids for returning instances and minting fresh
unique ids for new/duplicated ones, so an editor-rewritten (or editor-saved) project stays
skippable. (Editor saves used to strip `identify_id`s, which silently broke per-object selection
on any previously saved project; such a project regains ids on its next save.) The skip mapping is
per **instance**: build items appear in instance-id order, so an object with a mix of printable
and skipped items skips only the toggled instances, while an object whose items are all
unprintable skips every instance.

## The sliced project is kept, so a print can be sliced again

Print history is otherwise G-code-deep: `PrintJob.fileId` points at an immutable snapshot of the
dispatched artifact, and "Reprint" re-sends exactly those bytes. That is right for "print that
again", and useless for "print that again with one thing changed": the project it came from was
never recorded, and for a slice started from the editor it may never have existed in the library
at all.

So every successful slice also preserves its **project**: the authoritative 3MF immediately before
the slicer's mechanical compatibility copy. For a model-studio slice, the browser owns that
boundary. After the user confirms the target, it freezes one `SlicingTarget`, bakes the edited
scene, authors the selected machine and process, rebinds the selected filament profiles, applies
every machine, process, global-filament and per-slot override, writes the plate and nozzle mapping,
heals legacy triangle-soup meshes, and uploads the result as an immutable hidden snapshot. The
request keeps the visible `sourceFileId` as lineage and names those bytes separately through the
versioned `preparedSource` contract.

The upload completion records a server-issued preparation proof beside the content-addressed
hidden snapshot. That proof binds the immutable bytes to two independent identities: `sourceFileId`
is the project lineage used by slice placement and history, while `contentBase.fileId` plus its
optional version is the exact current or archived file the editor opened. They differ after Save As.
The proof also binds the contract version, slicer engine, frozen target, current real-printer model,
and the exact custom-machine body when that machine must accompany the slice. The server still applies ZIP
safety limits, verifies the required package/settings shape and target identities, resolves named
workspace presets to confirm they remain available, but does not apply those bodies to the archive
or recompute the browser's output. Per-nozzle process overrides are the one comparison that is not
verbatim: the bake lays them onto the selected printer's nozzle columns by variant name, as Bambu
Studio does, so the browser sends the source project's process layout (`processOverridesLayout`,
outside the proof digest) and the check redoes that transfer (`processOverrideWasWritten`). The slice endpoint accepts the prepared path only when that proof matches the
request exactly; an ordinary print-history snapshot cannot claim the contract, and changing a
target after staging requires a fresh bake. A short proof lease covers the stage-to-enqueue gap;
once queued, the persisted job reference keeps the prepared source retriable without depending on
that lease. The API does not repeat the browser's scene, settings,
machine, or mesh rewrites. The only project setting it may change is the live Filament Track Switch fact, which cannot safely be frozen
in a browser while a job waits in the queue; that change is made only in the disposable input copy.
The slicer service likewise treats the embedded project settings as authoritative: it does not load
process or filament profiles over them, synthesize missing settings, or restamp the sliced project
from request metadata. A selected custom machine is the narrow runtime exception. The API carries
the exact workspace-owned preset already verified by the preparation proof, and the slicer loads it
only so BambuStudio can resolve the User preset's inherited machine identity and so embedded custom
bed assets can receive task-local paths. The same machine and overrides were already authored into
the project; overwriting that preset after preparation invalidates the proof and requires a fresh
bake. Built-in machines need no sidecar. Attachment bytes already embedded in the prepared 3MF are
removed from the later JSON job request so the attachment limit cannot collide with the API's much
smaller control-request limit. The browser removes stale `slice_info` nozzle groups
that crash the CLI and authors the per-plate manual map. The slicer only reads that map back for the
`--filament-map` argument the engine requires; it does not rewrite the staged archive.

Large editor saves and prepared slicing snapshots use the resumable library upload protocol. Chunk
writes pace themselves against the API's advertised shared write budget, and that pacing remains
cancellable. The upload reserves request headroom for other UI actions, but its final completion
request may spend that reserve so fully uploaded bytes do not wait for the rate window to reset
before the library or prepared-snapshot commit begins. Any wait before that request is reported as
an upload pause, not as project preparation. A visible save locks cancellation when completion
begins because the file or version mutation may already commit. A prepared-snapshot operation may
still be abandoned throughout completion and reconciliation because the snapshot cannot print
without the later job request and unreferenced-snapshot cleanup reclaims it.
When a second Slice attempt supersedes the first, the older attempt's completion and recovery
callbacks cannot clear or change the newer preparation dialog.

The editor retains its last successful prepared source for the open session. A later Slice action
reuses it before baking or uploading when the scene, object overrides, pinned content base, frozen
target, and slicer version are structurally identical. Plate scope is deliberately not part of the
prepared-source identity because the same authored project can feed distinct per-plate cache keys.
Any byte-affecting edit invalidates the reuse and stages a new immutable project.

Non-editor callers do not hold an opened archive or the complete editor state, so they retain the
legacy API preparation path. `slice-settings-authoring.ts` writes their process and filament
profiles, overrides, plate type, and runtime switch fact into the project after the machine pass;
the API then performs the legacy mesh heal before handing the result to the slicer. Both paths use
the same shared setting and mesh transforms so their meaning cannot drift.

**The invariant that makes legacy authoring safe to run before the engine:** the authored config
must describe what the engine actually did, so authoring cannot change a slice's output. That is
MEASURED, not reasoned:
the same project (declaring `sparse_infill_pattern=3dhoneycomb`, `top_shell_layers=4`,
`top_surface_pattern=monotonic` against a custom preset) was sliced twice against a builtin preset,
once with this pass and once without, and both runs produced identical G-code:
`grid/5/monotonicline`, the PRESET's values.

That A/B settled a question worth writing down for the legacy path: **a process preset loaded on the command line
overrides the project's embedded process values outright, so a project's `different_settings_to_system`
deltas are inert once a preset is loaded.** The process step therefore lets the preset win. An earlier
cut of this code restored those deltas, on the theory that the CLI honoured them. It does not, and
restoring them left the kept project declaring changes the print never had (the phantom-changed-
settings failure mode). The FILAMENT step is deliberately the other way round:
`rebindProjectFilamentPhysics` preserves a slot's declared keys, which is right there because a
filament preset binds per slot rather than being loaded wholesale over the project.

Authoring the selected process into both the browser-prepared and legacy inputs also closed
"picked Extra Fine, silently got the project's
0.20mm": the chosen preset's values are written into the project before the engine sees it, so no
later step can fall back to whatever the project happened to carry. (That failure reached users
through the compatibility-fallback retry, which blanked a preset's *identity* via
`sanitizeProjectSettingsConfig` but not its values. The retry itself is gone, see below; authoring
is what makes it unnecessary.)

The mechanics, and why each piece is where it is:

- `slicing-jobs.ts` **stages** a copy into its own temp dir before returning, because `sourcePath`
  lives in a dir the `finally` deletes. It **preserves** only after `persistArtifact` succeeds:
  a `snapshotKey` exempts a row from every age-based sweep, leaving it reclaimable only once nothing
  references it, so writing one for a cancelled or unsaved slice leaks bytes. Which attempt won still
  matters even though the only retry left re-runs UNCHANGED inputs (the crash retry): the preserved
  project must be the bytes the winning attempt handed the engine, never an earlier attempt's.
- Every entry in the chain's `rewrittenSourcePaths` owns its containing directory: the cleanup
  removes the whole dir, so a rewrite step must `mkdtemp` rather than write beside its input.
- `sliced-project-preservation.ts` stores it via `ensureLibrarySnapshotFromLocalPath` (hidden,
  `origin: 'snapshot'`, content-addressed, so slicing the same project repeatedly stores one copy)
  and records `sourceProjectFileId` + `sliceSettingsJson` on the sliced **output**. Not on the
  snapshot: snapshots are shared between any two files with identical bytes and cannot carry
  per-slice facts.
- `library-printing.ts` copies both onto the `PrintJob` at dispatch, so the association survives
  the output being deleted. `library-files.ts` clears them on an overwrite (fresh content, stale
  provenance) and carries them across an `unhideSlicedOutput` merge (the surviving row now holds
  the output's bytes).
- The preserved settings (`preservedSliceSettingsSchema`) are deliberately narrow: engine target,
  preset target, plate, newer-file acknowledgement. Everything else is baked into the project;
  re-sending it would apply it twice. The preset target rides along only so the dialog can seed
  its pickers.
- Process overrides are authored UNDECLARED and filament overrides DECLARED, matching what the
  editor's own two save paths do (`applyGlobalProcessOverrides` vs `applyFilamentSlotOverrides`).
  The asymmetry is pre-existing, not an oversight here: a saved global process override becomes the
  project's baseline, while a material tune stays marked as the user's edit so it keeps a reset.
- **No job, no kept project.** A preserved project only earns its place if the user went on to START
  A PRINT (or deliberately kept the sliced output): a slice they abandoned must leave nothing behind.
  The write still happens during the slice, because that is the only moment the prepared bytes exist;
  what enforces the rule is that survival is conditional on a reference. Two halves:
  `discardHiddenSlicedOutput` → `discardUnreferencedProjectSnapshot` deletes promptly when the user
  closes the dialog, and `pruneUnreferencedProjectSnapshots` is the backstop for the paths that never
  reach it (closed tab, crashed browser, or the output itself aged out). Both delete only when NOTHING
  references the row, and "nothing" means EVERY relation, not just the project-side ones: a kept output
  (`LibraryFile.sourceProjectFileId`), a job's project link (`PrintJob.sourceProjectFileId`), and a job's
  dispatched artifact (`PrintJob.fileId`). The row is content-addressed, so it is shared between slices
  of identical bytes. Omitting that last relation was not a leak but data loss: `origin`/`snapshotKey`
  do not distinguish a preserved project from a dispatched print's snapshot, so the sweep matched print
  artifacts, and `onDelete: SetNull` then blanked `PrintJob.fileId`, silently costing Reprint on every
  print older than the retention window. Snapshot rows are exempt from every other cleanup pass, so
  without this the leak is permanent.

The web offers it as "Slice again" beside Reprint on both history surfaces (`JobsView`,
`PrinterSummaryCards`), which open `SliceThenPrintFlow` on the preserved project. Because the
project now declares its own presets, the dialog derives the right ones with no seeding, which is
the same rule as everywhere else (see "project presets are the basis").

## Unchanged slices are reused

A hidden workspace slice first checks a durable, per-source cache before it enters the native
engine scheduler. The cache identity hashes the exact source bytes, selected engine descriptor,
resolved preset contents, complete output-affecting request, target bridge, execution printer
model, and live Filament Track Switch state. Placement-only values such as the destination folder,
browser owner, visible source/version row ids, and prepared-source proof id are excluded because
they cannot change G-code. Changing any actual slice input is therefore a miss. Within an open
editor, the browser reuses its prepared source when those inputs are unchanged, so the cache lookup
happens without first rebuilding and uploading the project.

After a completed editor slice, closing only the results dialog retains that hidden output's job
reference in browser memory. Repeating the identical slice reopens the seeded result immediately and
does not create an API job. The retained output is discarded as soon as the editor's plate, scene,
or slice settings change, or when the owning editor closes. The request identity is checked again at
submission as a final guard. It is intentionally not persisted in browser storage: if the page or
browser exits before that best-effort discard, the unreferenced-output sweep reclaims it after
`LIBRARY_UNREFERENCED_SLICE_RETENTION_HOURS`.

The reusable artifact is a hidden, content-addressed snapshot, never the transient output row the
slice dialog owns. A hit copies that immutable artifact into a fresh hidden slice row and then
finishes the job normally. Save, Print, Back, Cancel, and two simultaneous dialogs can consequently
operate on their own outputs without mutating or deleting the shared cache. Cache lookup happens
before scheduler admission, so a hit does not occupy a slicer slot.

Slice timing uses each finished plate's G-code header when available, summing those estimates for
the whole job. BambuStudio's JSON export remains a fallback; its per-plate timing can be absent
from merged all-plate exports, while `slice_info.config` may repeat the whole-job prediction on
every plate. A contradictory per-plate breakdown is hidden when G-code timing is unavailable.
Material length and weight are overlaid from the finished artifact's `Metadata/slice_info.config`.
Some BambuStudio releases report
`total_used_m: 0` in `result.json` despite writing the correct `used_m` into the 3MF and G-code;
the artifact is authoritative because it describes the file that will actually print.

There is one active cache entry per workspace and source lineage. A successful slice replaces that
entry; a hit refreshes its last-use time. Entries expire after
`LIBRARY_UNREFERENCED_SLICE_RETENTION_HOURS`, then the ordinary unreferenced-snapshot pass reclaims
the artifact and preserved project bytes when no print, kept output, prepared proof, or other cache
entry references them. Cache reads and writes are best-effort: storage or database failure falls
back to a real slice or leaves the completed slice usable.

## Calibration (plugin surface)

Filament calibration (`calibration` plugin: `apps/api/src/plugins/calibration/`,
`apps/web/src/plugins/calibration/`) is a **consumer of the slicing pipeline**, not a
third feature. It generates disposable calibration prints, runs them through the *same*
job queue and print dispatcher as any other slice, and saves the measured result per
filament identity for reuse. It never reaches into the editor or the pipeline internals:
it builds a 3MF on disk and hands it to `POST /api/slicing/jobs` like everything else.

Six printable calibration kinds are built in `build-3mf.ts` from procedural geometry in
`geometry.ts`. The generators intentionally do not redistribute BambuStudio's AGPL model assets.

| Kind | Geometry | How the swept variable is encoded | Slice-time process overrides |
| --- | --- | --- | --- |
| **Pressure advance** (`pressureAdvance`) | one `tower_with_seam` tower (`pressureAdvanceTower`) | a `Metadata/custom_gcode_per_layer.xml` sidecar injects `M400` + `M900 K…` at each height band, so K steps up the tower | `PA_TOWER_PROCESS_OVERRIDES`: rear seam, 2 walls, no top/infill, and a brim (see the brim invariant below) |
| **Flow ratio** (`flowRatio`, pass 1/2) | a grid of patches (`flowRatioPlate`), one object per offset | each patch object carries its own `print_flow_ratio` metadata override (`currentFlowRatio * (100 + offset) / 100`) so one slice prints the whole ladder | `FLOW_PROCESS_OVERRIDES`: solid readable top surface at a neutral base flow |
| **Temperature** (`temperature`) | a banded hexagonal tower (`temperatureTower`) | `M104` changes the nozzle temperature by 5 C every 10 mm | PA-style hollow tower settings and a stabilizing brim |
| **Max volumetric speed** (`maxVolumetricSpeed`) | a short 12-sided vase tower (`maxVolumetricSpeedTower`) | the known nozzle-derived bead area converts each requested mm3/s value to a linear speed; `M220` applies that speed against a fixed 100 mm/s wall baseline | one-wall spiral vase, fixed line width/layer height, cooling slowdown disabled |
| **VFA** (`vfa`) | a 16-sided vase tower (`vfaTower`) | `M220` raises speed every 5 mm against a fixed 100 mm/s wall baseline | one-wall spiral vase, cooling slowdown disabled |

| **Retraction** (`retraction`) | two hollow posts with labelled height bands (`retractionTower`) | marked bands select paired, relative E-axis retract/restore distances in the slicer worker | fixed 0.8 mm baseline, relative extrusion, no wipe or extra restart distance |

Retraction uses `Metadata/printstream_retraction_calibration.json` to opt the generated
project into a bounded toolpath rewrite. `retraction-calibration-gcode.ts` changes only
paired E-only retract/restore moves, including pairs crossing band boundaries. Deposition,
startup and ending commands stay intact. Absolute extrusion, wipe-style retraction, unmatched
pairs and missing bands fail the slice rather than producing misleading labels. The packaged
G-code checksum is regenerated. Ordinary projects without the marker bypass this step.
A real Bambu Studio 2.8.2.61 slice verified the 0 / 0.2 / 0.4 mm sweep and its checksum.

**Automatic Micro Lidar PA.** X1-series printers can run firmware's standalone Flow Dynamics
routine. Preparation freezes the selected preset's temperatures and loaded tray identity;
the explicit Print action rechecks the printer, nozzle, filament and plate guard before
sending `extrusion_cali`. The observer must see a fresh active job finish with the same task
identity before reading `extrusion_cali_get_result`. Disconnect, interruption, failure and
bounded deadlines fail closed. Firmware's latest result cannot identify a run after restart,
so interrupted runs must be repeated. Only a matching tray, filament and nozzle with confidence
code zero becomes a native-mode PS result. Saving uses the ordinary result dialog and never
sends `extrusion_cali_set` or `extrusion_cali_sel`. Firmware may retain its own temporary
measurement; PS does not create a named hardware profile. This path bypasses slicing because
the printer authors the measurement pattern, and reserves the printer against other PS dispatches.

**Run lifecycle.** A `CalibrationRun` row tracks state `slicing → readyToPrint →
printing → awaitingResult → saved` (or `failed`), managed by `run-manager.ts`.
Discarding deletes the run instead of adding a parked lifecycle state.
The build produces a **hidden** library 3MF; `run-manager` enqueues it on the slicing job
queue (`processSettingOverrides` carry the per-kind overrides), reconciles the queue on
read to advance `slicing → readyToPrint` (recording the job's `outputFileId` on the run),
and dispatches through `print-dispatcher.ts` pinned to the chosen AMS tray via
`ams_mapping` (`calibrationAmsMapping` + `trayIndexToAmsSlot`). The web wizard
(`CalibrationSlicePrintModal`) tracks the slice inline and mirrors the library
slice-result UI (shared `SliceEstimates` panel + a **Preview** button that opens the
model-studio gcode overlay via the `library.overlays` `PluginSlot` on `run.outputFileId`)
but has no save-to-library (the run *is* the tracked entity).

**Result application** (measured best band → reused on matching filament):

- **Pressure advance K has explicit per-slice and durable printer-profile paths.** The material
  menu contributes `enable_pressure_advance` and `pressure_advance` alongside other selected
  values. Shared filament authoring translates explicit Bambu K overrides into a marked
  `M400`/`M900` block appended to the material's existing start script, because Studio ignores
  the native pressure-advance setting on Bambu machines. The activation hook runs after startup
  and on material changes. Reauthoring replaces only that generated block, preserving custom
  script content. Do not override removes the ephemeral contribution, not an existing printer/profile value.
  New K towers and their saved results use the same shared linear command, `M400` followed by
  `M900 K... L1000 M10`. The result's `pressureAdvanceMode` is persisted independently of its
  source run; old runs/results without a mode remain native, never silently converted. Manual
  entry asks which mode was measured. The internal `printstream_pressure_advance_mode` slice
  setting is consumed by shared filament authoring before writing engine settings.
  Neither native nor linear plugin results are copied to printer-side profiles. Native results
  retain plain `M900 K...` when selected for slicing. Printer profiles are managed manually in AMS.
  See Bambu's [linear-mode explanation](https://forum.bambulab.com/t/flow-calibration/892/11).
  This command path needs hardware acceptance in addition to the authored-project tests.
  The AMS editor follows Studio's existing-profile selection: preserve the reported selection
  when opening a slot; on a filament change, choose an existing same-name profile or Default.
  Confirming the AMS edit sends the selection to the printer. Loading a library spool does not
  create or replace printer profiles from plugin values.
- **Filament-owned values are slice-time values keyed by filament identity.** `store.ts` persists a
  `CalibrationResult`. Hardware applicability is independent of filament scope: select one or
  more printer models, or one or more named printers. Nozzle diameter always matches exactly.
  Identity separates manufacturer, material type, product line, and colour. Product line uses
  the inventory's `materialSubtype` field: Polymaker / PETG / PolyLite PETG and Bambu / PLA /
  PLA Metal are distinct examples. Leaving the product line unspecified matches every line
  with the other selected attributes. Known tray and slicing preset names resolve through
  `filamentProductLineFromPresetName`; colour-catalogue families must never supply product
  identity. Tracked spool fields take precedence over tray-derived fields. Calibration capture
  on the API and web uses `calibrationFilamentIdentityFromTray`, matching the slice picker.
  The shared `resolveTargetedCalibrationValue` matcher prefers an eligible named-printer rule
  over a model rule, then a spool-specific result over an identity result, then the most specific
  identity. Model-only slicing never adopts a named-printer rule. Existing rows without a target
  retain their original single-model applicability. Named targets are validated within the workspace. Tying a run to the loaded
  spool uses the pull-based `slotFilamentResolvers` registry (filled by `filament-manager`). In a
  workspace slice surface, the `slicing.material.status` slot resolves each selected material and
  contributes K, flow ratio, temperature, max volumetric speed, and retraction settings to that
  material's `filamentMappings[].settingOverrides`. The material row opens a grouped calibration
  menu with one value or Do not override per type, allowing different types to be used together. These settings are ephemeral:
  disabling the plugin or changing the material removes them. An explicit material-settings
  override wins over the calibrated value, with that priority disclosed in the tooltip.
  The public editor has no workspace plugin graph and receives no contribution.
  A VFA result is stored and shown but remains
  advisory: it is a global process speed, and silently selecting one filament's result for a
  multi-material job would be incorrect.
- **Calibration state is visible before slicing.** The `printer.amsSlot.status` plugin slot renders
  a compact marker on loaded AMS slots. It uses the core loaded-spool registry when available, then
  the same shared precedence matcher as slicing, so a spool-specific result visibly overrides a
  broader family result.

**Hardware acceptance checklist.** A release smoke test uses a real printer and a custom,
non-Bambu filament for the full path: print a PA tower, enter its best band, save the K
value, then confirm the printer's profile is unchanged. Run flow pass 1 and pass 2, save
the result, reopen a normal workspace slice with that filament selected, confirm the calibrated
flow chip and `filament_flow_ratio` in the prepared project, then unload and reload the filament and
confirm the printer profile is unchanged. This remains a physical acceptance test; automated tests cover
resolution precedence, automatic observation deadlines and slice-setting composition but cannot assert printer firmware state. Also run automatic X1 calibration, save its measured K in PS, and verify hardware profiles remain unchanged. Print a retraction tower and check that its labelled bands correspond to the actual result.

## The public editor

On the hosted cloud, `/3mf-editor` mounts the **same `EditorView`** with no account and no workspace. The route and its anonymous API are not mounted by self-hosted, native, or OSS deployments. It is not a fork or
a reduced variant: the difference is entirely in the seams the host supplies (project source, save
target, import store, materials, preset manager, config resolvers), which is why the editor itself
has no "is this public?" flag anywhere.

It is not server-LESS, only workspace-less. Editing and saving remain in the tab. The catalogue,
bed mesh, flush tables, and built-in preset resolves come from `/api/public/slicing/*`. A project is
uploaded only after the user explicitly clicks Slice, and then only after the browser has baked the
complete engine-ready v1 project.

Public execution is a separate ephemeral lifecycle (`private/cloud/public-slicing/jobs.ts`), not a workspace job
with invented library ids. A random bearer capability protects status, cancel, retry, log, and
download; only its digest is retained. Input arrives as exact-offset resumable chunks, and inputs
and outputs are deleted after the configured short TTL. The module has no Prisma, library, bridge,
printer, history, or dispatch dependency. `slicing-execution-scheduler.ts` is the only shared seam:
paid workspace jobs rank above free workspace jobs, both rank above anonymous jobs, and production
keeps anonymous concurrency below total capacity so at least one workspace slot remains available.
A one-slot development process may lend that slot to the editor because it has no competing users.
Public callers are spread by prior starts within their lane and receive a queue position plus an
estimate based on observed slice durations.

When a job finishes, its response carries the same engine-reported `SlicingMetadata` and filament
mappings as a workspace job. The public and workspace result dialogs share `SliceResultPanel` and
`SliceEstimates`, including print and preparation time plus each material's weight and length; only
their footer actions differ. The browser downloads the temporary G-code archive once and keeps it
in memory for both Download and the shared full toolpath preview; opening Preview does not upload
the result back to the API.

The uploaded project is hostile input at both boundaries. The browser inflates it under compressed,
per-entry, aggregate-expanded-size, entry-count and duplicate-name limits; a stalled worker is never
retried on the UI thread. The API repeats those checks, and the slicer service independently limits
its HTTP body and walks the ZIP before starting BambuStudio. Public prepared snapshots clear
`post_process`: those commands run on the slicer computer rather than the printer, so the browser
warns that they will not run and the API plus slicer both reject any client that bypasses that pass.
Printer G-code is preserved. The server Compose deployment requires slicer authentication, gives
each invocation a fresh BambuStudio home, drops Linux capabilities, enables `no-new-privileges`,
uses a read-only container root, and caps memory, CPU and process count. The trusted service owns
runtime engine installation as root with only `CHOWN`, `DAC_OVERRIDE`, `KILL`, `SETGID`, and
`SETUID`; every hostile native BambuStudio child drops to a private per-job uid and gid. Installed
engines are root-owned with group/other write bits removed, `/work` itself is not writable by native
processes, and each unguessable disposable job tree is traversable only by its own group. The file
size rlimit and a slicer-owned output ceiling stop native output before it fills the shared work
area, whose server Compose mount is additionally bounded by a 4 GB tmpfs so many-file output cannot
fill the host disk. Native children also receive an
allowlisted runtime environment rather than the service bearer token or deployment environment, so
a parser compromise cannot replace the executable used by later slices or authenticate back to the
engine-management service.

Everything else (arrange, transform, materials, process/filament presets and their tune dialogs,
per-object overrides, machine retarget on save) works, as does importing geometry from an STL, a
STEP, or another 3MF. Absent by design: every library affordance, import FROM the library (gated on
`EditorImportStore.supportsLibrarySource`) and export TO it (gated separately, on the save target not
being library-backed, since that is a question about where a save lands rather than what the store
can read).

What the host must answer for itself, and where:

| Capability | Workspace host | Public host |
| --- | --- | --- |
| Project bytes | `GET /api/library/:id/archive` | the user's file, via File System Access where supported, else an `<input type=file>` |
| Save | bakes in the tab, then persists through the resumable library upload as a new library version | bakes in the tab, writes back to the file (download fallback) |
| Staged imports | uploaded, parsed server-side | parsed in the tab, off the main thread (`importStagingWorker.ts`: STL, the shared 3MF extractor, and the OCCT WASM for STEP); same formats, no library source |
| Presets | workspace catalogue + custom presets | `/api/public/slicing/*` + the user's browser-stored presets |
| Preset resolution | `/api/slicing/profiles/resolve-*` | `/api/public/slicing/resolve-*`, **builtin ids only** |
| Slice execution | persistent workspace job and library result | temporary token-protected job, matching slice estimates, in-browser G-code preview, and download |

Two rules hold the boundary. **The anonymous routes resolve built-in presets and nothing else**: a
`custom:` id is workspace data and is refused at the route, while a `project:` preset is resolved in
the BROWSER from the file's own `project_settings.config`, because the file lives only in that tab.
And **a host advertises only what it can do**: `EditorImportStore.supportsLibrarySource` and
`importableFormats` gate the library entry points and the file picker's `accept`, so the public
editor cannot offer an action that then fails. Both were unconsumed once, and the result was a
"Load from library…" item that opened a picker whose every request 403s.

One accepted limitation: a project built on a workspace CUSTOM preset cannot be diffed against that
preset here (it is unreachable), so the tune dialogs fall back to a weaker baseline. **Which
baseline was used is reported by the RESOLVER** (`SettingsBaselineOrigin` on the
resolve response) rather than re-derived by the host; the dialog renders the matching caveat
through the shared `SettingsBaselineNote`:

| Tier | Baseline | What a marker means |
| --- | --- | --- |
| exact | the preset the project names | what the user assumes; no caveat |
| parent | the standard preset it derives from | a real comparison, against a different preset: an edit whose value equals that standard cannot be flagged |
| partial | a browser-stored preset whose own parent did not resolve | only the keys the preset defines itself are compared |
| declared | nothing resolved | the file's own record of what it changed, not a comparison |

Reporting it from the resolver is the point. Computing it host-side answered per PRESET while the
resolver answers per SLOT, and knew nothing about presets the user had uploaded into their own
browser, so the one tier with a genuinely incomplete baseline was also the one that said nothing.

## Invariants

- **A failed slice is graded on the `--pipe` channel, and retried in exactly two ways.** The engine
  writes its `{"message":…,"total_percent":N}` progress frames ONLY to the `--pipe` FIFO
  (`cli_callback_mgr_t::notify` returns early without one, and `total_percent` appears nowhere else
  in BambuStudio's source); its diagnostics go to stdout/stderr. `classifyCliFailure`
  (`apps/slicer/src/slice-error.ts`) therefore takes those as separate texts, and
  `formatSliceEngineCrashError` must be handed the all-channel one: it decides whether a signal
  death (exit 134-139) was a load/teardown flake worth one retry or a deterministic engine crash to
  name and stop on, and fed console output alone it sees 0% and answers "flake" every time. That
  shipped broken and cost an observed slice a second full run into an identical
  SIGABRT at "Detect overhangs for auto-lift", 66%, with the actionable message never shown. The two
  retries, and there are only two: the API's ONE automatic crash retry with **unchanged** inputs
  (`isTransientSlicerCrashExit`), and the USER's, `POST /api/slicing/jobs/:id/retry`, which re-arms
  the same job id in place. The old third one, which silently dropped the built-in presets the
  engine rejected and reported success on a print nobody configured, is gone and must not come back.
  Where the engine names a cause we report it in ITS terms, not in generic advice
  (`classifyCliFailure`), and the raw log is reachable from the app through `SlicingEngineLog`
  (`apps/web/src/components/`), which fetches `GET /slicing/jobs/:id` because the LIST response
  strips engine output to the last system line. Both exist because a collision whose real cause was
  one model's supports reaching into another reached the user as one wrong sentence, with the line
  that named both models visible only in the container log.
  A tower conflict also names the generated supports and tower brim as possible causes: their
  paths can overlap even when the editor's model mesh and estimated tower box look separate.
- **A from-scratch project's settings must survive the save.** A new-project scaffold
  (`buildEditedThreeMf(null, …)`) embeds no `Metadata/project_settings.config`, so the save path
  synthesizes one: `buildEditedThreeMf` composes the filament / plate-type (`curr_bed_type`) /
  prime-tower rewrites onto `'{}'` and writes the entry when the base has none, and the editor's
  chosen machine rides the retarget path (built by the web even when the project has no source
  model; `retargetSavedProjectMachine` upserts from an empty object). The slicer side has the
  matching guard: `apps/slicer/src/project-settings-fallback.ts` completes an absent OR partial
  embedded config via a genuine `--export-settings` merge (overlaying the project's own values),
  because the CLI's BBL-project loader segfaults on structurally incomplete settings. Two
  hard-won specifics: a PROJECT-PRESET slice (`project:process:…`) loads no external profiles at
  all (the export args are derived from the preset names the embedded settings carry, resolved
  against the slicer's builtin catalog), and the export must always cover the FILAMENT domain
  (falling back to Generic PLA), because a filament-less export omits the per-filament override
  arrays (`filament_retraction_length`, …) and the bare loader segfaults on those alone.
  A third specific: the export cannot run with HALF a machine/process pair. With no 3MF loaded,
  a machine preset and no process (the normal state of a project-preset slice that resolved a
  machine file) exits 239 deterministically, as does the mirror case. So
  `ensureMachineProcessPairForExport` derives the missing half from the embedded settings'
  lineage (`print_settings_id` → `inherits_group` → the machine's `default_print_profile`,
  kept only when its `compatible_printers` accepts the loaded machine's SYSTEM name, mirroring
  the CLI's own test) or drops the loaded half so a filaments-only export proceeds. The editor
  makes this path rare in the first place: its SLICE emits the sceneEdit through the same
  `authorFilamentConfigs` pass as its save (`filamentConfigAuthoring.ts`), so a material change
  reaches the slicer with the new preset's physics authored in rather than with the dropped
  arrays that made the config partial. A selected 3MF project material has no external slice
  profile ID, but the editor still resolves its project ID on save and repair. If that project's
  slot has no physics, the named installed preset supplies the missing values.
  Preset resolution reads the original 3MF slot identified by `sourceIndex`, not the slot's
  current list position or session id. A material reorder changes both of those addresses while
  the source archive stays fixed.
  When the export itself FAILS (e.g. the CLI's exit 239 "process not compatible with printer"
  from a cross-model machine/process pairing), the guard throws with that reason instead of
  slicing the incomplete config (proceeding is always the deterministic segfault), keeping the
  `Slicer CLI exited with code N` message shape the API's slicing queue classifies (today only
  `isTransientSlicerCrashExit`, for a signal death). The web
  dialog guards the same class at the source: a set-but-incompatible machine/process selection
  (state predating a printer switch) blocks submission with a named reason instead of reaching
  the slicer at all (`printerProfileIncompatible`/`processProfileIncompatible` in
  `SliceFileModal`).
- **`flush_volumes_matrix` is `filaments^2 x extruders`, not `filaments^2`, and `flush_multiplier`
  is one entry per extruder.** BambuStudio stores the matrix as
  one `filaments x filaments` block PER EXTRUDER (`PrintConfig.hpp` `get_flush_volumes_matrix`
  slices block `e`; `BambuStudio.cpp` sizes it `project_filament_count^2 * new_extruder_count`).
  A machine retarget changes the extruder count, so anything that rewrites project settings must
  re-derive both for the NEW topology: `retargetProjectSettingsToMachine` and
  `applyFilamentList` both do, via `repairFlushVolumesMatrix`/`repairFlushMultiplier`
  (`packages/shared/src/flush-volumes-matrix.ts`). Getting this wrong is not a soft failure:
  BambuStudio only repairs an undersized matrix inside its flush-volume recompute block, which it
  SKIPS unless `--filament-colour` was passed, the matrix is absent entirely, the extruder count
  differs from the project's own, or `nozzle_volume_type` mismatches. A retarget satisfies none
  of them, so the short matrix survives and the engine reads the missing block out of bounds:
  a deterministic SIGSEGV at ~71% ("Detect overhangs for auto-lift", CLI exit 139). The multiplier
  half fails later and louder: `GCode.cpp` validates the matrix against
  `filament_colour.size()^2 * flush_multiplier.size()` (the heads count comes from
  `flush_multiplier`, NOT `nozzle_diameter`, and an ABSENT multiplier defaults to ONE entry), so a
  correct matrix beside a stale multiplier fails every multi-filament slice at "Generating G-code"
  with "Flush volumes matrix do not match to the correct size!" (exit 156; the check escapes only
  single-filament projects). The multiplier detection (`isFlushMultiplierInconsistent`) models the
  engine's escapes exactly so working files are never flagged. An ABSENT
  matrix is safe (absence is one of the recompute triggers), so it is deliberately not flagged.
  Projects already saved with the defect are NOT healed at rest: the shared index parser flags
  them (`needsSettingsRepair` on the 3MF index and the `LibraryFile` DTO), the editor shows the
  repair banner on open (staged repair + save), and the print-prep dialog BLOCKS its slice/print
  submit with the advisory pointing at the editor. An editor slice needs no gate: its bake
  re-authors project settings through `applyFilamentList` and is therefore already correct.
- **Purge volumes are editable, and the edit is checked against the material list it lands on.**
  The editor's Materials section opens a flushing-volumes dialog (BambuStudio's "Flushing volumes
  for filament change"): the per-pair grid, the per-extruder multiplier, and a re-calculation.
  It rides `SceneEdit.flushVolumes`: a DEDICATED seam rather than the generic global process
  overrides, because those are applied last, *after* the repair pass, so a mis-sized matrix
  arriving that way would be written verbatim with nothing left to catch it. The bake's
  `applyFlushVolumes` therefore runs AFTER `applyFilamentList` (the user's numbers beat the remap)
  and BEFORE `repairProjectSettingsDocument`, and DROPS a grid whose shape does not match the
  filament set the bake is actually writing: a matrix authored for a different material list
  describes purges between filaments that no longer exist, and forcing it to fit would either
  scramble it or write the exit-139 shape. The multiplier is per-extruder and independent of the
  filament set, so a stale one is conformed instead; which KEY it lands in follows the project's
  `prime_volume_mode` through `flushMultiplierKeyForPrimeVolumeMode`, since BambuStudio's own
  dialog reads and writes `flush_multiplier_fast` in Fast mode.
- **The remaining Bambu multi-material project controls share the same material authoring seam.**
  Mixed filament slots are virtual entries referencing two or three same-type physical slots;
  their ratios and optional Hermite gradient are parsed and written by
  `packages/shared/src/mixed-filament.ts`, while tray mapping expands them back to physical
  components. The engine support was proven against the shipped slicer before the editor exposed
  the control. Per-plate first-layer and later-layer filament sequences round-trip through
  `plate-filament-sequence.ts`; list changes reconcile each custom order by retaining survivors and
  appending new physical slots, and mixed filaments disable sequencing as they do in BambuStudio.
  Model Studio allows deleting any material while at least one remains. A used material requires
  a chosen replacement; unassigned imports count as using the first material and retain the
  chosen replacement explicitly when that default is deleted. Assignments, colour paint, layer changes and process references move in
  one combined undo step. Source paint counts only for surviving mesh parts without a session paint
  replacement. Until the source paint scan and scene load finish, material removal stays guarded;
  the baked plate index cannot prove current usage after an edit. Uncertainty does not count as
  actual usage for prime towers or badges. History snapshots retain the base-to-session material map.
  Material removal and replacement invalidate inactive plate thumbnails, including on undo/redo,
  and regenerate them progressively; superseded captures cannot publish stale images.
  At slice submission, both editor hosts translate the target material mappings from stable
  session IDs to the saved list positions before preparing bytes and submitting the same target;
  otherwise a deletion or reorder assigns preset physics to the wrong slots.
  `SceneEditFilament.replacedSourceIndices` carries deleted base-slot
  references separately from `sourceIndex` (the settings template), so untouched archive paint and
  settings use the same replacement. Chained deletions carry those aliases forward. History
  frames from before the first replacement retain identity aliases to the pinned original bytes,
  independently of configuration template indices rebased by a later save.
  Sync AMS replaces the complete project material list in live tray order, preserving surviving
  session ids and refusing to remove a tail slot still used by an object. Dual-nozzle grouping uses
  `filament-grouping.ts`: exhaustive valid bipartitions below ten physical filaments, then a bounded
  deterministic local search, scored from the project purge matrix (or the verified colour formula
  when no matrix is stored). Profile `filament_printable` masks and extruder variants are hard
  constraints; Convenience mode prefers the printer's loaded sides and is absent when a Filament
  Track Switch is ready. Every result writes the existing material-to-toolhead map, so saved projects
  and `--filament-map` slicing cannot disagree. The same dialog owns
  `enable_filament_dynamic_map`; the three purge modes author `prime_volume_mode` and keep the normal
  and fast multiplier sets independent.
- **The suggested volumes are a verified port of BambuStudio's calculation, and its measured tables
  are read from the slicer at runtime.** `packages/shared/src/flush-volume-calc.ts` ports
  `FlushVolCalculator` + `WipingDialog::CalcFlushingVolumes`; it was diffed against BambuStudio's
  own compiled code over 69,696 cases (three dataset codes x three dead volumes x an 88-colour
  palette) and matches exactly, including the 32-bit float rounding: computed in double, black to
  white truncates to 559 instead of 560, and that is the most common two-material pairing there is.
  Studio does not trust its own formula where it has measurements: it ships tables of real purge
  volumes (`resources/flush/flush_data_*.txt`) and prefers a table hit within DeltaE2000 5. The gap
  is large (a mean 80 mm3, up to +286, always over-purging), so those tables are served from the
  slicer image (`apps/slicer/src/flush-data.ts` -> `/api/slicing/flush-data` and its public twin)
  rather than vendored: same reasoning as `bed-model.ts`, and it means they track whichever
  BambuStudio actually slices. Their ABSENCE is supported: no slicer, or an engine shipping none,
  falls back to the formula, exactly as Studio does with a missing data file.
  The compiled-in half (the formula's constants, the support floors, the dataset filenames) CANNOT
  be read at runtime, so it is generated by `scripts/dev/generate-flush-volume-model.mjs` from the
  vendored source into `generated/flush-volume-model.generated.ts`; `flush-volume-calc.test.ts`
  re-derives it and fails if BambuStudio retunes anything. Re-run the generator after a vendor bump.
- **The engine is asked for its own answer, because the image and the vendored source drift apart.**
  The generator's test compares against `tmp/bambustudio-src`, but the slicer IMAGE is bumped
  independently of it, so an engine upgrade with no re-vendor moves the numbers with nothing
  failing. The CLI recomputes `flush_volumes_matrix` whenever `--filament-colour` is passed, and
  `--export-settings` runs that path with no model and no slice, so it is a fast probe rather than a
  slice: `apps/slicer/src/flush-calibration.ts` -> `/api/slicing/flush-calibration` (+ its public
  twin) -> `evaluateFlushCalibration`, cached per target. It is a DIAGNOSTIC (it never gates the
  editor, it only decides whether the dialog may claim parity), and a probe that cannot run reads as
  "unchecked", never as "agrees".
  It has already earned it: it caught `readProjectFlushContext` reading a variant-wide machine array
  POSITIONALLY. On a machine with extruder variants (H2D) `nozzle_flush_dataset` and `nozzle_volume`
  are indexed by (extruder x variant), five entries for two extruders. And BambuStudio resolves an
  extruder's row by matching `<extruder_type> <nozzle_volume_type>` against
  `printer_extruder_variant` with `printer_extruder_id` (`get_index_for_extruder`). Positional
  indexing is right for extruder 0 and wrong for extruder 1, so only the SECOND nozzle was
  mis-priced, invisible to 69,696 calculator tests, because the calculator was never the problem.
  The probe also settled two places the engine and its own GUI disagree, both resolved in the
  ENGINE's favour since it is what purges: the variant lookup above (its dialog indexes
  positionally), and `get_min_flush_volumes(config, 0)` being hoisted out of the CLI's per-extruder
  loop, so every extruder uses extruder 0's dead volume.
- **An object's material must be written at OBJECT level in `model_settings.config`, not only on
  its `<part>`.** For an INLINE-MESH object (one part reusing the object's own id, the shape the
  bake used to write for replaced/imported objects) the CLI does not honor the part-level
  `extruder`, so the object silently prints with **filament 1** whatever its parts say, A/B-proven
  on a real project (plate objects assigned material 2 sliced as PLA until the object entry was
  added, then as PETG). In the COMPONENTS layout the CLI binds part-level entries fine (measured:
  a mixed-material components object with no object entry sliced each part correctly). Desktop
  BambuStudio writes the extruder at both levels, and the bake now does too (the imported-object
  writers in `bake-documents.ts`, and `applyPartFilamentOverrides` keeps the object entry in step
  whenever a reassignment leaves every filament-carrying part on one slot). Files saved before
  this carry the part-only shape; `repairs/object-extruder.ts` detects them (`objectExtruder`
  reason) and the staged repair adds the missing entry at save time. Parts DISAGREEING is still derivable when
  every carrying part has its own entry: more than one part means components layout (3MF objects
  are mesh XOR components), each volume overrides the object slot, so the first part's value is
  engine-inert and merely restores the BambuStudio shape. The one genuinely ambiguous case is
  MIXED coverage (a carrying part with no entry inherits the object slot): those objects are
  reported by name, never written: giving their uncovered parts a material in the editor lets the
  next repair derive cleanly.
- **ONE repair model: repairs happen in the editor, staged and undoable.** Wherever an editor is
  open, workspace or public, the notice's Repair pins `settingsRepairStaged` in the editor state
  as an undoable edit (`SceneEdit.repairSettings`), and the bake applies the shared `repairs/`
  implementations as its LAST project_settings / model_settings step: authoring always wins
  first, every repair is inspect-gated, and a healthy document rides through untouched. Nothing is
  written until the user saves, and undo restores the banner. There is NO instant server-side
  repair: a surface with no editor session (the print-prep dialog) blocks its submit on
  `needsSettingsRepair` and its advisory points at the editor, because a flagged file is repaired
  deliberately, never printed through slice-time fix-ups the user never sees. An archived version
  stays advisory everywhere: repairing it means restoring it first, a decision the user makes
  knowingly.
- **A project newer than the engine is refused, not degraded.** BambuStudio compares the 3MF's
  version against its own **major.minor only** and exits `CLI_FILE_VERSION_NOT_SUPPORTED` (-24,
  process exit 232) before loading anything, so no preset or retry can rescue the slice. The shared
  index parser surfaces the project's version (`projectVersion`, parser v17) and
  `packages/shared/src/bambu-file-version.ts` owns the comparison; `SliceFileModal` warns and
  blocks, and the user may override with an explicit acknowledgement that passes the CLI's own
  `--allow-newer-file` escape hatch. The override is deliberately not automatic: bypassing the
  vendor's gate lets an older engine silently misread newer settings, so a slice that succeeds is
  not proof the G-code is right. Beta engines can be bundled for this (`prerelease: true` in
  `apps/slicer/docker/slicer-targets.mjs`) but are never selected by default.
- **Calibration PA-tower brim must be `outer_only`, never `brim_ears`.** In our
  BambuStudio fork `brim_ears` is the *painted* brim type: it emits nothing unless manual
  ear points are painted into `Metadata/brim_ear_points.txt`, which the tower has none of,
  so a tall narrow tower would print with **no brim and poor adhesion**. `outer_only` is a
  full automatic perimeter brim (BambuStudio's own tower recipe sets no brim at all; ours
  adds one deliberately). See `PA_TOWER_PROCESS_OVERRIDES` in `run-manager.ts`.
- **Shared 3MF index + scene parsers.** Both pure parses are produced by one shared module,
  `@printstream/shared/three-mf` (`index-parser.ts`, `scene-parser.ts`). The index parse is
  consumed by `apps/api/src/lib/three-mf-reader.ts` and `apps/bridge/src/library-3mf.ts`; the
  scene parse by that same reader and by the web's public 3MF editor (`/3mf-editor`), which
  unzips the user's file in the browser. Editing and saving stay local; an explicit Slice uploads
  only the browser-prepared temporary copy. Changing the index shape means editing that parser
  once, updating the shared schema, and bumping `THREE_MF_INDEX_PARSER_VERSION`; see
  the API development notes and the bridge development notes. Keep both parsers Node-free; each app
  owns its own ZIP I/O and caching. (All 3MF *writing* (`three-mf-scene-builder.ts`,
  `three-mf-output.ts`) still lives only in the api modules.)
- **Nozzle-id mapping** in the slicer's `output-metadata.ts` must stay byte-for-byte;
  see the slicer development notes.
- **A `slice_info.config` record must describe the project's CURRENT filament set, or not exist.**
  It records one `<filament>` entry per filament a PREVIOUS slice used, and BambuStudio builds its
  per-plate nozzle grouping from those entries
  (`MultiNozzleUtils::load_nozzle_infos_with_compatibility` consumes `slice_filaments_info`). A
  record covering fewer filaments than the project has makes the engine derive a SHORT filament map
  and read it out of bounds, aborting the slice on a garbage extruder id (issue #63: a project
  sliced with one material, then given a second, failed with "can not be printed on extruder
  21840"). The editor save therefore DROPS a record that no longer matches the filament set it is
  saving (`three-mf-scene-builder.ts`) rather than carrying it forward: the per-filament usage a
  slice produced cannot be invented for a material that was never sliced, so the honest state is no
  record until the project is sliced again. `sliceRecordFilamentIds` in
  `@printstream/shared/three-mf` is the shared check.
- **A manual dual-nozzle assignment must be passed on the CLI, not only written into the 3MF.**
  The MODE comes from the per-plate `filament_map_mode` metadata in `model_settings.config`; the
  MAP goes on the `--filament-map` flag (`apps/slicer/src/filament-map-args.ts`, comma-separated,
  one entry per filament). BambuStudio takes `filament_map` from its command-line config, falling
  back to the plate's map and then to a one-entry default `{1}`; when that fallback reaches the
  default, the manual-mode check reads it out of bounds and aborts with a garbage extruder id
  (issue #63). The flag removes the dependency on that fallback. Keep writing the map into the
  3MF so the saved artifact matches the gcode, but do not rely on it to take effect.
- **Editor nozzle assignment** (`SceneEditFilament.nozzleId`, 0 = right / 1 = left) is persisted on
  save by `three-mf-scene-builder.ts`: `filament_nozzle_map` is written **verbatim** as the runtime
  nozzle id (same inverse-free mirror as the slicer, per that same invariant), each `slice_info`
  `<filament>` `group_id` is moved onto the chosen nozzle (it outranks `filament_nozzle_map` once a
  project has concrete slice usage), and `extruder_nozzle_stats` is rebuilt so a stale single-active
  reading can't short-circuit every filament onto one nozzle. The read side (`extractNozzleMapping`)
  and this write side share `sliceExtruderForNozzleId` for the physical-extruder conversion. In
  modern sliced files, a filament's `group_id` references a plate-local `<nozzle id>` whose
  `extruder_id` is a ONE-based index into `physical_extruder_map`; multiple nozzle groups can feed
  one physical head. Both parser and editor writer resolve that table before using the extruder
  map. Legacy files without nozzle entries retain direct extruder group ids. Cover any change with a
  read→write→read round-trip through `buildThreeMfIndex`.
- **A project snapshot is only written for a slice whose output was persisted.** Snapshot rows are
  exempt from every cleanup pass, so one written for a cancelled, failed, or discarded slice is
  bytes nothing will ever reference or reclaim. Stage the copy early (the prepared project's temp
  dir is deleted the moment the slice returns), preserve it late.
- The editor reflects new state through scene re-render, not optimistic UI guesses.

## Known god files / target decomposition (roadmap)

These predate the two-feature framing; split them incrementally toward it (each split is its
own verified change; do not big-bang):

- **Done:** `apps/api/src/lib/three-mf.ts` (~3.7k lines) split into `three-mf-internal.ts`
  (shared ZIP I/O + abort/escape helpers + `rewriteModelSettingsThreeMf`), `three-mf-reader.ts`
  (read/index/scene parse: both halves now delegate to the shared `@printstream/shared/three-mf`
  parsers, leaving ZIP I/O + caching here), `three-mf-scene-builder.ts` (editor:
  `buildEditedThreeMf`/`writeArrangedThreeMf`), and `three-mf-output.ts` (slicing: single-plate/
  thumbnail output + sliced-gcode object previews). Dependencies flow one way
  (output/scene-builder → reader → internal); `three-mf.ts` is now a re-export barrel for the
  stable public API. Consumers still import from `three-mf.ts`; migrating them to the focused
  modules is a later increment.
- **Done:** `apps/web/src/pages/LibraryView.tsx` was reduced to the file-browser
  orchestration. `SliceSettingsController` and `SliceSettingsPanel` now live in
  `components/library/SliceSettingsPanel.tsx`, with the related dialogs and focused
  helpers beside them.
- `apps/web/src/plugins/model-studio/EditorView.tsx` remains the main decomposition
  target. Undo/redo history, save flows, the WebGL scene, paint, mesh booleans, and
  simplification already live in focused hooks. Continue with separate, verified
  extractions for project/plate loading, import and export flows, and the text, SVG,
  and cut tool controllers. Keep `EditorView` as the session coordinator, keep
  scene-model logic in `lib/editorModel.ts`, and avoid moving shared mutable refs
  across several boundaries in one change.
