-- spec.md AC-PRG66: a grant from before the switch does not count, because its version did not record commits by hand. No grant can be
-- stored while the switch is off. json_type also finds a JSON null. The other settings stay.
UPDATE task SET settings_json = json_remove(settings_json, '$.autoOpen') WHERE json_type(settings_json, '$.autoOpen') IS NOT NULL;
