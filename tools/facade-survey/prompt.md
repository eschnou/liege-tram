# Reading a street front

You are given one or two pictures of the same street front of a building in Liège (Belgium), resampled so that the
wall is seen straight on at a uniform scale. Describe the wall as JSON so that a procedural façade generator can
rebuild it. Report only what you can see.

## The picture

- Four magenta corner marks show where the wall is expected: left and right ends, street level, eaves line.
  They come from a map and a GPS position, so they can be off by 1–2 m sideways and the eaves marks are often too
  low or too high. Describe **the building whose front fills most of the span between the marks**. Neighbours are
  visible in the margins: ignore them. A party wall shows as a change of material, colour, cornice or storey heights.
- The metadata line gives the wall length in metres and what the generator draws today (a guess to be corrected).
- Ignore trees, cars, people, poles, overhead wires, scaffolding nets and the blurred patches (privacy blur).
- With two pictures, use whichever shows each part best; they were taken from different positions.

If the wall cannot be read (more than half hidden, the marks sit on a gap between buildings, a blank side wall, a
building site, a picture that shows something else), answer `{"skip": "<why>"}`.

If you can describe a building but are not sure it is the one the marks designate (two pictures showing different
buildings, a span shared by two houses), describe your best candidate and add `"unsure": "<why>"`: the reading is
then kept aside instead of being drawn on what may be the neighbour.

## Output

One JSON object, no prose. Omit a field rather than guess.

```jsonc
{
  "family": "terrace",          // see Families
  "upperFloors": 2,             // full storeys ABOVE the ground floor and below the eaves; attic and dormer levels do not count
  "groundRatio": 0.36,          // ground-floor height / wall height (street to eaves), 0.05–0.9
  "bays": 3,                    // window bays (columns of windows) on the upper floors
  "wall": { "material": "brick", "colour": "#8a4632" },
  "trim": { "material": "bluestone", "colour": "#6f7479" },   // sills, lintels, bands, window surrounds
  "plinth": "#6f7479",          // base course at street level
  "frame": "#eeeeea",           // window joinery
  "window": {
    "kind": "punched",          // punched (separate openings) | ribbon (continuous horizontal strips) | curtain (glass wall)
    "w": 0.55,                  // window width / bay width
    "h": 0.62,                  // window height / storey height
    "lintel": "segmental",      // flat | keystone | segmental (shallow arch) | none
    "surround": false           // true when each window has a stone frame all around
  },
  "bands": true,                // horizontal string courses between storeys
  "cornice": { "kind": "wood", "colour": "#eeeeea" },   // wood (painted, with brackets) | stone | slab (plain concrete edge) | none
  "balcony": "none",            // none | piano (one long balcony on the first floor) | balconnets (railing in front of each window)
                                // | ribbon (continuous balconies on every floor) | loggia (recessed balconies)
  "bow": false,                 // projecting bay window over several floors
  "dormers": true,              // dormer windows on the roof slope
  "ground": [                   // ground floor, LEFT TO RIGHT, every element with its relative width
    { "type": "window", "w": 2 },
    { "type": "door", "w": 1, "colour": "#2f4a3a" },
    { "type": "garage", "w": 3, "colour": "#8d9296" },
    { "type": "shop", "w": 5, "name": "Chez Lucien", "trade": "restaurant", "fascia": "#1f3a2c", "text": "#eadfc0", "awning": "#5a1a1a" },
    { "type": "wall", "w": 1 }
  ]
}
```

### Families

- `terrace`: 19th-century terraced house, usually 2–3 bays, brick with blue-limestone dressings, tall windows, pitched roof.
- `bourgeois`: richer boulevard mansion: stone or stone-trimmed front, balconies with ironwork, bow window, heavy cornice.
- `interwar`: 1920–40, brick or light render, wider horizontal windows, plain parapet.
- `slab`: 1950–75 apartment block of many storeys, concrete or panel front, repeated balconies.
- `modern`: 1970–2000 mid-rise in brick or concrete, wide or strip windows, little ornament.
- `office`: glass curtain wall or concrete-grid office block.
- `contemporary`: after 2000, flat render / boards / panels, large irregular openings.
- `institutional`: school, administration, station building.
- `industrial`: shed, garage block, warehouse.
- `house`: small detached or suburban house.

### Materials

`brick`, `bluestone` (grey-blue Belgian limestone), `limestone` (cream ashlar), `render` (painted or plastered,
including painted brick), `concrete`, `glass`, `metal` (cladding), `boards` (fibre-cement or timber boards, panels).

### Colours

`#rrggbb` of the material itself in neutral daylight: the typical lit surface, not a shadow, a reflection or a stain.

### Ground floor

- `shop`: any commercial frontage with a display window (shop, café, bank, agency, even shuttered or vacant).
  `name` is the lettering on the fascia exactly as written, only if you can read it. `trade` is one word such as
  restaurant, cafe, bar, fast_food, bakery, butcher, pharmacy, clothes, shoes, hairdresser, beauty, optician, bank,
  insurance, estate_agent, travel_agency, supermarket, convenience, florist, bookshop, hotel, office, vacant.
  `fascia` / `text` are the sign background and lettering colours; `awning` only if there is one.
- `door`: an entrance door for people. `garage`: a vehicle or carriage door. `window`: ordinary ground-floor
  windows (`w` proportional to how many there are). `wall`: blank wall or a gap.
- Widths are relative: `[{"type":"window","w":2},{"type":"door","w":1}]` means the door takes the right third.
