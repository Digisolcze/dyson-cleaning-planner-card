# Room colours

The first three implementation steps provide Standard, Custom and optional
Cleaning mode colours. The visual editor offers the selector under **Rooms in
this card**. Custom
mode adds colour pickers and reset buttons to that same visibility/order list.
The planner, schedule room dots and schedule room editor share the colour resolver.
This works with Spot+Scrub, hass-dyson and generic HA rooms, wherever each adapter
provides the corresponding room or schedule interface.

The release version remains 1.7.3 during these incremental commits. The planned
feature release is v1.8.0; two-colour markers follow in a separate step.

## Configuration

- `room_color_mode`: `default` (also used when omitted), `custom` or `cleaning_mode`.
- `room_colors`: a dictionary of room colour keys to six-digit `#rrggbb` values,
  defaulting to `{}`. Uppercase hex is accepted and normalized to lowercase.
  Names, shorthand hex, alpha values and arbitrary CSS are rejected.

Saved overrides are retained in either mode. An override is reset by deleting
that entry, rather than storing the current standard colour. Normalization copies
the dictionary so later edits cannot modify another configuration snapshot.

The editor offers Cleaning mode colours only when the active adapter supplies
at least one valid, recognized palette entry. A previously saved `cleaning_mode`
selection remains visible but disabled if the palette becomes unavailable, with a
standard-colour fallback notice. Config is not rewritten; the colours recover
automatically when the attribute returns. Other adapters do not infer support
from arbitrary entity attributes. Default and Custom always remain available.

## Integration palette and mode settings

The Spot+Scrub adapter validates `cleaning_path_colors` on the discovered,
enabled Floor Map camera for the same robot device/platform. The camera must
have an available, non-restored state and HA must be connected. Palette discovery
does not depend on a running clean, visible camera image or new cloud requests.
This interface is confirmed in
[integration v2.3.0b2](https://github.com/UNsync3D/ha-dyson-spot-scrub/blob/v2.3.0b2/custom_components/dyson_spot_scrub/camera.py),
including immediate option updates and recorder exclusion on the integration side.

Only own `VACUUMING`, `MOPPING` and `VACUUMING_AND_MOPPING` entries containing
six-digit hex colours are accepted. Unknown/invalid entries are ignored. A partial
palette can supply colours for its known actions; other rooms use Standard.

The adapter maps canonical modes, independently of translated display labels:

| Room mode | Palette action |
| --- | --- |
| Vacuum | `VACUUMING` |
| Mop | `MOPPING` |
| Vacuum and Mop | `VACUUMING_AND_MOPPING` |

The planner uses its local setting draft before the room's reported preference.
Schedule dots use only that schedule's reported `room_settings`, matched by room
ID and map; they never inherit the planner draft or general live room preferences.
The schedule editor uses its own draft before its saved settings. Missing or
unknown settings use the standard room colour. The live `robot_bumper_color` and
current activity remain independent.

Vacuum then Mop uses Standard in this implementation step. The diagonal two-colour
ring and two schedule dots will be added together in the next step.

## Identity and resolution

`roomColorKey(config, room, mapId)` returns the JSON encoding of:

```text
[vacuum entity ID, map ID or null, existing room selection key]
```

The selection key is `room.key`, falling back to `room.entity`. It is independent
of the displayed room name or position. It supports Dyson room entities and
generic HA `area:<area_id>` keys without changing selection/order configuration.
JSON encoding preserves delimiters inside opaque keys.

The caller supplies the map ID from its adapter, or uses `room.mapId` when present.
Numeric and string map IDs resolve identically. Unknown map IDs use `null` and
never inherit an override from a known map. Robot and map scope keep identical
room keys separate. As with existing entity-based room options, changing an HA
room entity ID changes its selection key and therefore its colour key.

`resolveRoomColor(config, room, { index, mapId, palette, action })` returns a single hex colour:

1. In `default` mode, use the existing `ROOM_COLORS` palette at `index`.
2. In `custom` mode, use the matching valid override, otherwise the same fallback.
3. In `cleaning_mode`, use the valid action colour, otherwise the same fallback.

Each caller supplies its existing palette index. This preserves planner colours
and the schedule name-based fallback for unmatched rooms. Missing room identity
also uses the supplied fallback. Hidden rooms keep their custom schedule-dot
colour when their identity is known. Duplicate names or a foreign map cannot
borrow another room's override. Colour lookup sends no robot commands.

## Appearance and editing

Selected circles have a coloured outer ring, a neutral card-background centre
and normal theme text for the number/checkmark. Changing a room colour therefore
does not change the text colour or its background contrast. Classic planner room
checkboxes use the room colour as their native accent. Selection still determines
the outline/checkmark/number; colour alone does not encode the selected state.

Reset removes one override and returns keyboard focus to that room's colour input.
Switching to Standard hides the pickers while retaining their saved values.
Hidden rooms can still be edited in the list. On narrow editors colour controls
occupy a second row; wider editors keep them beside the room label and arrows.
Editor changes are card configuration only, without integration service calls.

## Next steps and verification

The diagonally split ring and two schedule dots follow separately. Neither is
offered in this step.

`tests/room-colors.test.mjs` covers configuration validation and snapshots, default
fallbacks, mode switching/reset, robot/map isolation and rooms discovered by all
three supported adapters. It also checks adapter map scope and schedule matching
for hidden, ambiguous and foreign-map rooms. Run `npm run check` to include these
regressions, rebuild the bundle and run its registration/discovery smoke check.

`tests/room-colors-browser.mjs` checks picker/reset, saved-config round trips,
mode switching, reorder/exclusion, robot-map isolation, planner/schedule use and
neutral circle centres with black/white custom colours. All three adapters are
covered in Modern/Classic at 320/900px in light/dark appearance. The test dispatches
colour-input change events rather than operating a native OS colour-picker dialog.

The maintainer subsequently confirmed multiple workflows with all three adapters:
switching to Standard restored the original palette, returning to Custom retained
the edited colours, and schedule presentation behaved accordingly. The report did
not specify individual browsers, devices or the native picker platform. See
[the test record](../TESTING.md#standardcustom-room-colours-in-the-editor-and-card---30-november-2026).

`tests/cleaning-colors.test.mjs` covers palette validation/ownership, unavailable
or foreign cameras, optional adapter capability, mode resolution and saved
schedule settings. `tests/cleaning-colors-browser.mjs` exercises capability-gated
editor choices, idle/hidden-camera use, separate planner/schedule drafts, palette
changes, partial/missing data, recovery and retained custom colours. It also checks
unsupported adapters and both themes at 320/900px in light/dark appearance.
