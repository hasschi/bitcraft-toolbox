#!/usr/bin/env python3
"""
BitCraft static-data parser.

Reads the Unity ScriptableObject `.asset` files (Unity YAML) from a local
sparse checkout of clockworklabs/BitCraftPublic and produces:

  data/bitcraft-data.json   - items / recipes / equipment / cargo + slim indexes
  data/parse-report.json    - counts, GUID-resolution failures, icon coverage,
                              zh-Hant localisation hit rates

Standard library only. The Unity YAML subset used by these assets is parsed
with a small indentation-based parser (no PyYAML dependency), so the script
runs in a clean Python 3 environment.

Usage:
  python3 tools/parse_static_data.py [--repo PATH] [--out DIR]
Defaults assume the repo is at ~/workspace/projects/BitCraftPublic and the
output goes to <site>/data next to this script's parent folder.
"""

import argparse
import csv
import json
import os
import re
import sys
from pathlib import Path

# ---------------------------------------------------------------------------
# Minimal Unity-YAML parser
# ---------------------------------------------------------------------------
# The .asset files are regular enough: a `MonoBehaviour:` mapping whose values
# are scalars, flow-style refs like `{fileID: 11400000, guid: abc, type: 2}`,
# `[]` empty lists, block lists (`- key: value`) and nested mappings.
# Plain scalars may be folded across lines (continuation lines are indented
# deeper than the key and are not `key:` lines themselves).

_KEY_RE = re.compile(r"^([^:]+):(?:\s+(.*))?$")
_GUID_RE = re.compile(r"guid:\s*([0-9a-fA-F]{32})")


def _looks_like_key(text: str) -> bool:
    """Heuristic: does this line start a new `key:` entry?"""
    if text.startswith("- "):
        return True
    m = _KEY_RE.match(text)
    if not m:
        return False
    # A folded continuation line rarely contains ': ' followed by more text
    # that parses as a fresh key at a deeper indent; treat `xxx:` / `xxx: y`
    # as a key only when the key part has no spaces except a few known cases.
    key = m.group(1)
    return " " not in key.strip() or key.strip() in {"m_Name"}


def _tokenize(text: str):
    """Return list of (indent, content) for the MonoBehaviour body."""
    lines = []
    in_body = False
    for raw in text.splitlines():
        if not in_body:
            if raw.rstrip() == "MonoBehaviour:":
                in_body = True
            continue
        if not raw.strip():
            continue
        indent = len(raw) - len(raw.lstrip(" "))
        lines.append((indent, raw.strip()))
    return lines


def _parse_scalar(value: str):
    value = value.strip()
    if value == "":
        return ""
    if value.startswith("{") and value.endswith("}"):
        # Flow mapping, e.g. an asset reference. Keep as raw string; callers
        # extract the guid with extract_guid().
        return {"__flow__": value}
    if value == "[]":
        return []
    if value.startswith("[") and value.endswith("]"):
        inner = value[1:-1].strip()
        if not inner:
            return []
        return [_parse_scalar(part) for part in inner.split(",")]
    # Numbers / bools
    if re.fullmatch(r"-?\d+", value):
        try:
            return int(value)
        except ValueError:
            pass
    if re.fullmatch(r"-?\d+\.\d+([eE][-+]?\d+)?|-?\d+[eE][-+]?\d+", value):
        try:
            return float(value)
        except ValueError:
            pass
    return value


def _parse_block(lines, i, indent):
    """Parse the block starting at lines[i] with the given indent.

    Returns (value, next_index)."""
    if i >= len(lines):
        return None, i
    if lines[i][1].startswith("- ") or lines[i][1] == "-":
        return _parse_list(lines, i, indent)
    return _parse_map(lines, i, indent)


def _parse_list(lines, i, indent):
    items = []
    n = len(lines)
    while i < n:
        ind, text = lines[i]
        if ind != indent or not (text.startswith("- ") or text == "-"):
            break
        rest = text[1:].strip()
        if rest == "":
            # Nested block on following lines.
            if i + 1 < n and lines[i + 1][0] > indent:
                val, i = _parse_block(lines, i + 1, lines[i + 1][0])
                items.append(val)
            else:
                items.append(None)
                i += 1
            continue
        if _KEY_RE.match(rest) and not rest.startswith("{"):
            # Inline first key of a mapping item: rewrite the line in place
            # with a virtual indent (dash counts as 2 columns).
            lines[i] = (indent + 2, rest)
            val, i = _parse_map(lines, i, indent + 2)
            items.append(val)
            continue
        # Plain scalar item, possibly folded.
        val_lines = [rest]
        i += 1
        while i < n and lines[i][0] > indent and not _looks_like_key(lines[i][1]):
            val_lines.append(lines[i][1])
            i += 1
        items.append(_parse_scalar(" ".join(val_lines)))
    return items, i


def _parse_map(lines, i, indent):
    result = {}
    n = len(lines)
    while i < n:
        ind, text = lines[i]
        if ind != indent or text.startswith("- "):
            break
        m = _KEY_RE.match(text)
        if not m:
            break
        key = m.group(1).strip()
        value = (m.group(2) or "").strip()
        i += 1
        if value == "":
            # Either a nested block or an empty scalar.
            if i < n and lines[i][0] > indent:
                val, i = _parse_block(lines, i, lines[i][0])
                result[key] = val
            elif i < n and lines[i][0] == indent and lines[i][1].startswith("- "):
                # Unity writes list items at the same indent as the key.
                val, i = _parse_list(lines, i, indent)
                result[key] = val
            else:
                result[key] = ""
            continue
        # Non-empty scalar: check for folded continuation lines.
        if not value.startswith("{"):
            parts = [value]
            while i < n and lines[i][0] > indent and not _looks_like_key(lines[i][1]):
                parts.append(lines[i][1])
                i += 1
            value = " ".join(parts)
        result[key] = _parse_scalar(value)
    return result, i


def parse_asset_file(path: Path) -> dict:
    text = path.read_text(encoding="utf-8", errors="replace")
    lines = _tokenize(text)
    if not lines:
        return {}
    value, _ = _parse_block(lines, 0, lines[0][0])
    return value if isinstance(value, dict) else {}


def extract_guid(value):
    """Extract the guid from a parsed reference value, or None."""
    if isinstance(value, dict) and "__flow__" in value:
        m = _GUID_RE.search(value["__flow__"])
        return m.group(1) if m else None
    if isinstance(value, str):
        m = _GUID_RE.search(value)
        return m.group(1) if m else None
    return None


def as_int(value, default=0):
    if isinstance(value, bool):
        return int(value)
    if isinstance(value, (int, float)):
        return int(value)
    try:
        return int(str(value).strip())
    except (TypeError, ValueError):
        return default


def as_float(value, default=0.0):
    if isinstance(value, (int, float)):
        return float(value)
    try:
        return float(str(value).strip())
    except (TypeError, ValueError):
        return default


def as_bool(value):
    if isinstance(value, bool):
        return value
    return as_int(value, 0) != 0


# ---------------------------------------------------------------------------
# Icon resolution
# ---------------------------------------------------------------------------

class IconResolver:
    """Maps an item's iconAssetName to a PNG under Sprites/.

    Resolution order (per project spec):
      1. variant syntax  Items/HexCoin[,3,10,500] -> first variant
      2. de-duplicate repeated GeneratedIcons/... path segments
      3. exact path, GeneratedIcons/ prefix, OldGeneratedIcons/ prefix,
         suffix (tail) match, basename match (case-insensitive)
      4. fallback Sprites/Unknown.png
    Stored paths are repo-relative, e.g.
      Assets/_Project/StaticAssets/_AddressedAssets/Sprites/GeneratedIcons/Items/X.png
    """

    SPRITES_REL = "Assets/_Project/StaticAssets/_AddressedAssets/Sprites"

    def __init__(self, repo: Path):
        self.sprites_root = repo / self.SPRITES_REL
        self.unknown_rel = f"{self.SPRITES_REL}/Unknown.png"
        self.by_rel = {}       # "GeneratedIcons/Items/X.png" (lower) -> actual rel
        self.by_suffix = {}    # tuple of tail segments -> rel
        self.by_basename = {}  # "x.png" (lower) -> rel
        for png in sorted(self.sprites_root.rglob("*.png")):
            rel = png.relative_to(self.sprites_root).as_posix()
            low = rel.lower()
            self.by_rel.setdefault(low, rel)
            parts = low.split("/")
            for cut in range(len(parts)):
                self.by_suffix.setdefault(tuple(parts[cut:]), rel)
            self.by_basename.setdefault(parts[-1], rel)

    @staticmethod
    def _expand_variant(name: str) -> str:
        if "[" not in name:
            return name
        head, rest = name.split("[", 1)
        inside, _, tail = rest.partition("]")
        first = inside.split(",")[0] if inside else ""
        return f"{head}{first}{tail}"

    @staticmethod
    def _dedupe(name: str) -> str:
        parts = name.split("/")
        for marker in ("GeneratedIcons", "OldGeneratedIcons"):
            idxs = [i for i, p in enumerate(parts) if p == marker]
            if len(idxs) > 1:
                parts = parts[idxs[-1]:]
        return "/".join(parts)

    def resolve(self, icon_asset_name: str):
        """Return (repo_relative_path, resolved_bool)."""
        if not icon_asset_name or not str(icon_asset_name).strip():
            return self.unknown_rel, False
        name = self._dedupe(self._expand_variant(str(icon_asset_name).strip()))
        candidate = name + ".png"
        low = candidate.lower()
        # Exact / prefixed paths.
        for cand in (low,
                     f"generatedicons/{low}",
                     f"oldgeneratedicons/{low}"):
            if cand in self.by_rel:
                return f"{self.SPRITES_REL}/{self.by_rel[cand]}", True
        # Suffix match on the full candidate path.
        parts = tuple(low.split("/"))
        for cut in range(len(parts)):
            hit = self.by_suffix.get(parts[cut:])
            if hit:
                return f"{self.SPRITES_REL}/{hit}", True
        # Basename match.
        hit = self.by_basename.get(parts[-1])
        if hit:
            return f"{self.SPRITES_REL}/{hit}", True
        return self.unknown_rel, False


# ---------------------------------------------------------------------------
# Main parsing
# ---------------------------------------------------------------------------

CATEGORIES = ["Item", "Crafting", "Equipment", "Cargo", "Tool", "Weapon",
              "Clothing", "Food", "Building", "Skill"]
# Small reference categories: only used so GUID references from recipes /
# tools / weapons resolve to names (buildingRequired points at BuildingType,
# toolsRequired and Tool.toolType point at ToolType, Weapon.type at
# WeaponType). Fetched via sparse-checkout alongside the main categories.
REF_CATEGORIES = ["BuildingType", "ToolType", "WeaponType"]

NAME_FIELDS = {
    "Item": "itemName",
    "Cargo": "cargoName",
    "Building": "buildingName",
    "Skill": "skillName",
    "BuildingType": "typeName",
    "ToolType": "toolTypeName",
    "WeaponType": "weaponTypeName",
}


def load_category(repo: Path, category: str):
    """Parse every .asset in one category folder.

    Returns list of (guid, asset_path, fields_dict)."""
    folder = (repo / "Assets/_Project/StaticData/ScriptableObjects" / category)
    out = []
    for asset in sorted(folder.glob("*.asset")):
        meta = Path(str(asset) + ".meta")
        guid = None
        if meta.exists():
            m = re.search(r"^guid:\s*(\S+)", meta.read_text(
                encoding="utf-8", errors="replace"), re.M)
            if m:
                guid = m.group(1)
        out.append((guid, asset, parse_asset_file(asset)))
    return out


def load_zh(repo: Path) -> dict:
    path = (repo / "Assets/_Project/StaticAssets/_AddressedAssets/I18N"
            / "zh-Hant.csv")
    table = {}
    if not path.exists():
        return table
    with path.open(encoding="utf-8-sig", newline="") as fh:
        for row in csv.DictReader(fh):
            src = (row.get("source") or "").strip()
            trans = (row.get("translation") or "").strip()
            if src and trans and src not in table:
                table[src] = trans
    return table


def zh_of(table: dict, english: str):
    if not english:
        return ""
    return table.get(english.strip(), "")


def main(argv=None):
    ap = argparse.ArgumentParser()
    ap.add_argument("--repo", default=str(
        Path.home() / "workspace/projects/BitCraftPublic"))
    ap.add_argument("--out", default=str(
        Path(__file__).resolve().parent.parent / "data"))
    args = ap.parse_args(argv)

    repo = Path(args.repo)
    out_dir = Path(args.out)
    out_dir.mkdir(parents=True, exist_ok=True)

    zh = load_zh(repo)
    icons = IconResolver(repo)

    raw = {cat: load_category(repo, cat) for cat in CATEGORIES}
    counts = {cat: len(rows) for cat, rows in raw.items()}
    for cat in REF_CATEGORIES:
        rows = load_category(repo, cat)
        if rows:
            raw[cat] = rows
            counts[cat] = len(rows)

    # GUID -> (category, id, name) across every fetched category.
    guid_map = {}
    for cat, rows in raw.items():
        name_field = NAME_FIELDS.get(cat)
        for guid, _path, fields in rows:
            if not guid:
                continue
            name = ""
            if name_field:
                name = str(fields.get(name_field, "") or "")
            if not name:
                name = str(fields.get("m_Name", "") or "")
            guid_map[guid] = {
                "category": cat,
                "id": as_int(fields.get("id"), 0),
                "name": name,
            }

    unresolved = {"recipe_io": 0, "recipe_refs": 0, "equipment_item": 0,
                  "index_refs": 0, "total_refs": 0}

    def resolve_ref(value, counter=None):
        """Resolve a reference field to guid_map entry or None."""
        guid = extract_guid(value)
        if guid is None:
            return None
        unresolved["total_refs"] += 1
        entry = guid_map.get(guid)
        if entry is None and counter:
            unresolved[counter] += 1
        return entry

    # --- Items -------------------------------------------------------------
    items = []
    item_icon_ok = 0
    zh_name_hit = 0
    zh_desc_hit = 0
    for _guid, _path, f in raw["Item"]:
        icon_raw = str(f.get("iconAssetName", "") or "")
        icon_path, ok = icons.resolve(icon_raw)
        item_icon_ok += int(ok)
        name = str(f.get("itemName", "") or "")
        desc = str(f.get("description", "") or "")
        zh_name = zh_of(zh, name)
        zh_desc = zh_of(zh, desc)
        zh_name_hit += int(bool(zh_name))
        zh_desc_hit += int(bool(desc))
        items.append({
            "id": as_int(f.get("id")),
            "name": name,
            "description": desc,
            "volume": as_int(f.get("volume")),
            "durability": as_int(f.get("durability")),
            "tier": as_int(f.get("tier")),
            "tag": str(f.get("tag", "") or ""),
            "rarity": as_int(f.get("rarity")),
            "compendium_entry": as_bool(f.get("compendiumEntry")),
            "model_asset_name": str(f.get("modelAssetName", "") or ""),
            "icon_asset_name": icon_raw,
            "icon": icon_path,
            "zh": {"name": zh_name, "description": zh_desc},
        })
    items.sort(key=lambda x: x["id"])
    item_by_id = {it["id"]: it for it in items}

    # --- Cargo -------------------------------------------------------------
    cargo = []
    cargo_icon_ok = 0
    for _guid, _path, f in raw["Cargo"]:
        icon_raw = str(f.get("iconAssetName", "") or "")
        icon_path, ok = icons.resolve(icon_raw)
        cargo_icon_ok += int(ok)
        name = str(f.get("cargoName", "") or "")
        desc = str(f.get("description", "") or "")
        cargo.append({
            "id": as_int(f.get("id")),
            "name": name,
            "description": desc,
            "tier": as_int(f.get("tier")),
            "tag": str(f.get("tag", "") or ""),
            "rarity": as_int(f.get("rarity")),
            "volume": as_int(f.get("volume")),
            "icon_asset_name": icon_raw,
            "icon": icon_path,
            "zh": {"name": zh_of(zh, name), "description": zh_of(zh, desc)},
        })
    cargo.sort(key=lambda x: x["id"])
    cargo_by_id = {c["id"]: c for c in cargo}

    # --- Recipes (Crafting) --------------------------------------------------
    def parse_stacks(stacks, is_input):
        out = []
        if not isinstance(stacks, list):
            return out
        for st in stacks:
            if not isinstance(st, dict):
                continue
            item_entry = resolve_ref(st.get("item"), "recipe_io")
            cargo_entry = resolve_ref(st.get("cargo"), "recipe_io")
            entry = {
                "item_id": item_entry["id"] if item_entry else None,
                "cargo_id": cargo_entry["id"] if cargo_entry else None,
                "quantity": as_int(st.get("quantity")),
                "type": as_int(st.get("type")),
            }
            if is_input and as_bool(st.get("hasConsumptionChance")):
                entry["consumption_chance"] = as_float(
                    st.get("consumptionChance"), 1.0)
            out.append(entry)
        return out

    recipes = []
    for _guid, _path, f in raw["Crafting"]:
        building = None
        br = f.get("buildingRequired")
        if isinstance(br, dict):
            b_entry = resolve_ref(br.get("building"), "recipe_refs")
            if b_entry is not None or extract_guid(br.get("building")):
                building = {
                    "building_id": b_entry["id"] if b_entry else None,
                    "name": b_entry["name"] if b_entry else "",
                    "tier": as_int(br.get("tier")),
                }
        levels = []
        if isinstance(f.get("levelsRequired"), list):
            for lv in f["levelsRequired"]:
                if not isinstance(lv, dict):
                    continue
                s_entry = resolve_ref(lv.get("skill"), "recipe_refs")
                levels.append({
                    "skill_id": s_entry["id"] if s_entry else None,
                    "skill_name": s_entry["name"] if s_entry else "",
                    "level": as_int(lv.get("level")),
                })
        tools = []
        if isinstance(f.get("toolsRequired"), list):
            for tr in f["toolsRequired"]:
                if not isinstance(tr, dict):
                    continue
                t_entry = resolve_ref(tr.get("tool"), "recipe_refs")
                tools.append({
                    "tool_id": t_entry["id"] if t_entry else None,
                    "tool_name": t_entry["name"] if t_entry else "",
                    "tier": as_int(tr.get("tier")),
                })
        asset_name = str(f.get("m_Name", "") or "")
        recipes.append({
            "id": as_int(f.get("id")),
            "asset_name": asset_name,
            "name": asset_name[len("Crafting_"):] if asset_name.startswith(
                "Crafting_") else asset_name,
            "action_name": str(f.get("actionName", "") or ""),
            "inputs": parse_stacks(f.get("input"), True),
            "outputs": parse_stacks(f.get("output"), False),
            "actions_required": as_int(f.get("actionsRequired")),
            "time_required": as_float(f.get("timeRequired")),
            "tool_durability_lost": as_int(f.get("toolDurabilityLost")),
            "building_requirement": building,
            "level_requirements": levels,
            "tool_requirements": tools,
            "is_passive": as_bool(f.get("isPassive")),
            "allow_use_hands": as_bool(f.get("allowUseHands")),
            "show_in_progression": as_bool(f.get("showInProgression")),
        })
    recipes.sort(key=lambda x: x["id"])

    # --- Equipment -----------------------------------------------------------
    equipment = []
    for _guid, _path, f in raw["Equipment"]:
        item_entry = resolve_ref(f.get("item"), "equipment_item")
        item_id = item_entry["id"] if item_entry else None
        level_req = None
        lr = f.get("levelRequirement")
        if isinstance(lr, dict) and extract_guid(lr.get("skill")):
            s_entry = resolve_ref(lr.get("skill"), "recipe_refs")
            level_req = {
                "skill_id": s_entry["id"] if s_entry else None,
                "skill_name": s_entry["name"] if s_entry else "",
                "level": as_int(lr.get("level")),
            }
        stats = []
        if isinstance(f.get("stats"), list):
            for s in f["stats"]:
                if isinstance(s, dict):
                    stats.append({
                        "stat_type": as_int(s.get("statType")),
                        "value": as_float(s.get("value")),
                        "is_percent": as_bool(s.get("isPercent")),
                    })
        buff_entry = resolve_ref(f.get("buff"), "index_refs")
        equipment.append({
            "id": as_int(f.get("id")),
            "item_id": item_id,
            "name": item_by_id.get(item_id, {}).get("name", ""),
            "slots": as_int(f.get("slots")),
            "visual_type": as_int(f.get("visualType")),
            "level_requirement": level_req,
            "stats": stats,
            "buff_id": buff_entry["id"] if buff_entry else None,
            "chance_per_hit": as_float(f.get("chancePerHit")),
            "skill": as_int(f.get("skill")),
        })
    equipment.sort(key=lambda x: x["id"])

    # --- Slim indexes ----------------------------------------------------------
    def ref_item_id(fields):
        entry = resolve_ref(fields.get("item"), "index_refs")
        return entry["id"] if entry else None

    tools_idx = []
    for _g, _p, f in raw["Tool"]:
        iid = ref_item_id(f)
        tt = resolve_ref(f.get("toolType"), "index_refs")
        tools_idx.append({
            "id": as_int(f.get("id")),
            "item_id": iid,
            "name": item_by_id.get(iid, {}).get("name", ""),
            "tool_type_id": tt["id"] if tt else None,
            "tool_type_name": tt["name"] if tt else "",
            "level": as_int(f.get("tier")),
            "power": as_int(f.get("power")),
        })

    weapons_idx = []
    for _g, _p, f in raw["Weapon"]:
        iid = ref_item_id(f)
        wt = resolve_ref(f.get("type"), "index_refs")
        weapons_idx.append({
            "id": as_int(f.get("id")),
            "item_id": iid,
            "name": item_by_id.get(iid, {}).get("name", ""),
            "tier": as_int(f.get("tier")),
            "weapon_type_id": wt["id"] if wt else None,
            "weapon_type_name": wt["name"] if wt else "",
            "min_damage": as_float(f.get("minDamage")),
            "max_damage": as_float(f.get("maxDamage")),
            "cooldown": as_float(f.get("cooldown")),
            "stamina_use_multiplier": as_float(f.get("staminaUseMultiplier")),
        })

    foods_idx = []
    for _g, _p, f in raw["Food"]:
        iid = ref_item_id(f)
        foods_idx.append({
            "id": as_int(f.get("id")),
            "item_id": iid,
            "name": item_by_id.get(iid, {}).get("name", ""),
            "hp": as_float(f.get("hp")),
            "up_to_hp": as_float(f.get("upToHp")),
            "stamina": as_float(f.get("stamina")),
            "up_to_stamina": as_float(f.get("upToStamina")),
            "hunger": as_float(f.get("hunger")),
            "teleportation_energy": as_float(f.get("teleportationEnergy")),
        })

    clothing_idx = []
    for _g, _p, f in raw["Clothing"]:
        asset_name = str(f.get("m_Name", "") or "")
        clothing_idx.append({
            "id": as_int(f.get("id")),
            "asset_name": asset_name,
            "name": asset_name[len("Clothing_"):] if asset_name.startswith(
                "Clothing_") else asset_name,
        })

    skills_idx = []
    for _g, _p, f in raw["Skill"]:
        skills_idx.append({
            "id": as_int(f.get("id")),
            "name": str(f.get("skillName", "") or ""),
            "title": str(f.get("title", "") or ""),
            "description": str(f.get("description", "") or ""),
            "skill_type": as_int(f.get("skill")),
            "category": as_int(f.get("skillCategory")),
            "max_level": as_int(f.get("MaxLevel"), 110),
            # Skill icons are font glyphs in-game (char codepoint), not PNGs.
            "icon_codepoint": as_int(f.get("icon")),
            "zh": {"name": zh_of(zh, str(f.get("skillName", "") or ""))},
        })

    buildings_idx = []
    for _g, _p, f in raw["Building"]:
        icon_raw = str(f.get("iconAssetName", "") or "")
        icon_path, _ok = icons.resolve(icon_raw)
        name = str(f.get("buildingName", "") or "")
        tiers = []
        if isinstance(f.get("functions"), list):
            for fn in f["functions"]:
                if isinstance(fn, dict):
                    tiers.append(as_int(fn.get("tier")))
        buildings_idx.append({
            "id": as_int(f.get("id")),
            "name": name,
            "description": str(f.get("description", "") or ""),
            "icon_asset_name": icon_raw,
            "icon": icon_path,
            "function_tiers": tiers,
            "zh": {"name": zh_of(zh, name)},
        })

    building_types_idx = [{
        "id": as_int(f.get("id")),
        "name": str(f.get("typeName", "") or ""),
        "category": as_int(f.get("category")),
    } for _g, _p, f in raw.get("BuildingType", [])]
    tool_types_idx = [{
        "id": as_int(f.get("id")),
        "name": str(f.get("toolTypeName", "") or ""),
    } for _g, _p, f in raw.get("ToolType", [])]
    weapon_types_idx = [{
        "id": as_int(f.get("id")),
        "name": str(f.get("weaponTypeName", "") or ""),
        "hunting": as_bool(f.get("hunting")),
    } for _g, _p, f in raw.get("WeaponType", [])]

    for lst in (tools_idx, weapons_idx, foods_idx, clothing_idx, skills_idx,
                buildings_idx, building_types_idx, tool_types_idx,
                weapon_types_idx):
        lst.sort(key=lambda x: x["id"])

    data = {
        "meta": {
            "source_repo": "clockworklabs/BitCraftPublic",
            "generated_by": "tools/parse_static_data.py",
            "counts": {
                "items": len(items), "recipes": len(recipes),
                "equipment": len(equipment), "cargo": len(cargo),
                "tools": len(tools_idx), "weapons": len(weapons_idx),
                "foods": len(foods_idx), "clothing": len(clothing_idx),
                "skills": len(skills_idx), "buildings": len(buildings_idx),
                "building_types": len(building_types_idx),
                "tool_types": len(tool_types_idx),
                "weapon_types": len(weapon_types_idx),
            },
        },
        "items": items,
        "recipes": recipes,
        "equipment": equipment,
        "cargo": cargo,
        "tools": tools_idx,
        "weapons": weapons_idx,
        "foods": foods_idx,
        "clothing": clothing_idx,
        "skills": skills_idx,
        "buildings": buildings_idx,
        "building_types": building_types_idx,
        "tool_types": tool_types_idx,
        "weapon_types": weapon_types_idx,
    }

    def rate(hit, total):
        return round(hit / total, 4) if total else 0.0

    report = {
        "asset_file_counts": counts,
        "parsed_counts": data["meta"]["counts"],
        "guid_resolution": {
            "total_refs_checked": unresolved["total_refs"],
            "unresolved": {
                "recipe_inputs_outputs": unresolved["recipe_io"],
                "recipe_building_skill_tool_refs": unresolved["recipe_refs"],
                "equipment_item_refs": unresolved["equipment_item"],
                "index_refs_tool_weapon_food_buff": unresolved["index_refs"],
            },
            "note": ("Remaining unresolved refs point at categories not "
                     "fetched in the sparse checkout (Buff, ClaimTech, "
                     "SecondaryKnowledge, Collectible) and are not needed "
                     "for recipe input/output or the detail page. Recipe "
                     "input/output item/cargo refs should be ~0."),
        },
        "icon_coverage": {
            "items": {"total": len(items), "resolved": item_icon_ok,
                      "rate": rate(item_icon_ok, len(items))},
            "cargo": {"total": len(cargo), "resolved": cargo_icon_ok,
                      "rate": rate(cargo_icon_ok, len(cargo))},
        },
        "zh_hant": {
            "table_entries": len(zh),
            "item_name": {"total": len(items), "hit": zh_name_hit,
                          "rate": rate(zh_name_hit, len(items))},
            "item_description": {
                "total": sum(1 for it in items if it["description"]),
                "hit": zh_desc_hit,
                "rate": rate(zh_desc_hit,
                             sum(1 for it in items if it["description"])),
            },
        },
    }

    with (out_dir / "bitcraft-data.json").open("w", encoding="utf-8") as fh:
        json.dump(data, fh, ensure_ascii=False, indent=1)
    with (out_dir / "parse-report.json").open("w", encoding="utf-8") as fh:
        json.dump(report, fh, ensure_ascii=False, indent=2)

    print(json.dumps(report, ensure_ascii=False, indent=2))
    return 0


if __name__ == "__main__":
    sys.exit(main())
