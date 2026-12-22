# Vault item pictures

`js/icons.js` is generated. It holds one SVG per product (4,500 products, every icon used exactly once), picked by
the rules in `tools/icon-map.mjs`, from these open-source sets (all credited in Settings):

- Material Design Icons, Apache 2.0 (`@iconify-json/mdi`)
- Game-icons.net, CC BY 3.0 (`@iconify-json/game-icons`)
- Tabler Icons, MIT (`@iconify-json/tabler`)
- Phosphor, MIT (`@iconify-json/ph`)
- IconPark, Apache 2.0 (`@iconify-json/icon-park`)
- Fluent Emoji High Contrast, MIT (`@iconify-json/fluent-emoji-high-contrast`)
- Material Symbols, Apache 2.0 (`@iconify-json/material-symbols`)
- Font Awesome 6 Solid, CC BY 4.0 (`@iconify-json/fa6-solid`)
- Lucide, ISC (`@iconify-json/lucide`)
- Health Icons, MIT (`@iconify-json/healthicons`)

To change a picture, edit the product's entry in the TABLE in `tools/icon-map.mjs` (one icon per product, never reused), then rebuild:

```
mkdir -p /tmp/iconsets && cd /tmp/iconsets && npm init -y && npm i @iconify-json/mdi @iconify-json/game-icons @iconify-json/tabler @iconify-json/ph @iconify-json/icon-park @iconify-json/fluent-emoji-high-contrast @iconify-json/material-symbols @iconify-json/fa6-solid @iconify-json/lucide @iconify-json/healthicons
cd <repo> && ICON_PKGS=/tmp/iconsets node tools/build-icons.mjs --check   # lists missing icons and products with no rule
ICON_PKGS=/tmp/iconsets node tools/build-icons.mjs                        # writes js/icons.js
```

Browse icon names at https://icon-sets.iconify.design/ (sets `mdi`, `game-icons`, `tabler`, `ph`, `icon-park`).
