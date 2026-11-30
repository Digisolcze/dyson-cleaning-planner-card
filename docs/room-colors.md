# Room colours

The first two implementation steps provide Standard and Custom room colours.
The visual editor offers the mode selector under **Rooms in this card**. Custom
mode adds colour pickers and reset buttons to that same visibility/order list.
The planner, schedule room dots and schedule room editor share the colour resolver.
This works with Spot+Scrub, hass-dyson and generic HA rooms, wherever each adapter
provides the corresponding room or schedule interface.

The release version remains 1.7.3 during these incremental commits. The planned
feature release is v1.8.0; integration colours follow in separate steps.

## Configuration

- `room_color_mode`: `default` (also used when omitted) or `custom`.
- `room_colors`: a dictionary of room colour keys to six-digit `#rrggbb` values,
  defaulting to `{}`. Uppercase hex is accepted and normalized to lowercase.
  Names, shorthand hex, alpha values and arbitrary CSS are rejected.

Saved overrides are retained in either mode. An override is reset by deleting
that entry, rather than storing the current standard colour. Normalization copies
the dictionary so later edits cannot modify another configuration snapshot.

`cleaning_mode` is not accepted yet. Palette discovery, per-view cleaning settings,
the two-colour marker and the integration fallback belong to later steps.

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

`resolveRoomColor(config, room, { index, mapId })` returns a single hex colour:

1. In `default` mode, use the existing `ROOM_COLORS` palette at `index`.
2. In `custom` mode, use the matching valid override, otherwise the same fallback.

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

Cleaning-mode colours, the integration palette and a diagonally split ring follow
separately. They are not offered by the editor in this step.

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
