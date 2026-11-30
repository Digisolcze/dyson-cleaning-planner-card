# Room colour configuration foundation

This is the first implementation step towards configurable room colours. It adds
configuration validation and a shared colour resolver only. The planner, schedule
chips, schedule room editor and visual card editor still use their existing
rendering. Setting the new fields does not change their appearance yet.

The release version remains 1.7.3 during this step. The planned feature release
is v1.8.0; editor controls and rendering will follow in separate commits.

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
and the schedule name-based fallback for unmatched rooms when rendering adopts
the resolver. Missing room identity also uses the supplied fallback. Looking up
colours does not write config, read integration entities or send robot commands.

## Next steps and verification

The next commit will connect this resolver to the planner, schedule chips and
schedule room editor, then add a mode selector, per-room colour pickers and reset
buttons to the existing visual editor room list. Selected room markers will use a
coloured outer ring with a neutral centre and normal theme text for the number or
checkmark. Cleaning-mode colours and a diagonally split ring follow separately.

`tests/room-colors.test.mjs` covers configuration validation and snapshots, default
fallbacks, mode switching/reset, robot/map isolation and rooms discovered by all
three supported adapters. Run `npm run check` to include these regressions, rebuild
the bundle and run its registration/discovery smoke check. Visual changes are not
part of this step and require later browser verification.
