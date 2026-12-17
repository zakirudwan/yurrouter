//! translator/formats/gemini.js: cleanJSONSchemaForAntigravity +
//! normalizeGeminiContents. Urutan fase dan mutasi mengikuti JS persis
//! (termasuk urutan kunci hasil).

use serde_json::Value;

use crate::js::*;

const UNSUPPORTED: &[&str] = &[
    "minLength",
    "maxLength",
    "exclusiveMinimum",
    "exclusiveMaximum",
    "minItems",
    "maxItems",
    "format",
    "multipleOf",
    "uniqueItems",
    "contains",
    "unevaluatedProperties",
    "unevaluatedItems",
    "contentSchema",
    "prefixItems",
    "additionalItems",
    "default",
    "examples",
    "$schema",
    "$defs",
    "definitions",
    "const",
    "$ref",
    "$comment",
    "deprecated",
    "readOnly",
    "writeOnly",
    "additionalProperties",
    "propertyNames",
    "patternProperties",
    "enumDescriptions",
    "anyOf",
    "oneOf",
    "allOf",
    "not",
    "dependencies",
    "dependentSchemas",
    "dependentRequired",
    "title",
    "optional",
    "~optional",
    "if",
    "then",
    "else",
    "contentMediaType",
    "contentEncoding",
    "cornerRadius",
    "fillColor",
    "fontFamily",
    "fontSize",
    "fontWeight",
    "gap",
    "padding",
    "strokeColor",
    "strokeThickness",
    "textColor",
    "errorMessage",
    "errorMessages",
    "x-errorMessage",
    "x-errorMessages",
    "markdownDescription",
    "x-intellij-html-description",
    "x-taplo-info",
    "x-taplo",
    "doNotSuggest",
    "suggestSortText",
    "minProperties",
    "maxProperties",
];

fn is_obj(v: &Value) -> bool {
    v.is_object() || v.is_array()
}

/// Object.values(obj) snapshot lalu rekursi ke nilai object/array.
fn recurse_values(obj: &mut Obj, f: &mut dyn FnMut(&mut Value)) {
    let keys: Vec<String> = obj.keys().cloned().collect();
    for k in keys {
        if let Some(v) = obj.get_mut(&k) {
            if is_obj(v) {
                f(v);
            }
        }
    }
}

fn remove_unsupported(v: &mut Value) {
    match v {
        Value::Array(a) => {
            for item in a.iter_mut() {
                remove_unsupported(item);
            }
        }
        Value::Object(obj) => {
            let keys: Vec<String> = obj.keys().cloned().collect();
            for k in keys {
                if UNSUPPORTED.contains(&k.as_str()) || k.starts_with("x-") {
                    delete(obj, &k);
                    continue;
                }
                if let Some(val) = obj.get_mut(&k) {
                    if is_obj(val) {
                        remove_unsupported(val);
                    }
                }
            }
        }
        _ => {}
    }
}

fn convert_const_to_enum(v: &mut Value) {
    let Value::Object(obj) = v else { return };
    if obj.contains_key("const") && !is_truthy(obj.get("enum")) {
        let c = obj.get("const").cloned().unwrap();
        set(obj, "enum", Value::Array(vec![c]));
        delete(obj, "const");
    }
    recurse_values(obj, &mut convert_const_to_enum);
}

fn convert_enum_values_to_strings(v: &mut Value) {
    let Value::Object(obj) = v else { return };
    if let Some(Value::Array(a)) = obj.get("enum").cloned() {
        let mapped: Vec<Value> = a
            .iter()
            .map(|e| Value::String(js_string(Some(e))))
            .collect();
        set(obj, "enum", Value::Array(mapped));
        if !is_truthy(obj.get("type")) {
            set(obj, "type", Value::String("string".into()));
        }
    }
    recurse_values(obj, &mut convert_enum_values_to_strings);
}

fn merge_all_of(v: &mut Value) {
    let Value::Object(obj) = v else { return };
    if let Some(Value::Array(items)) = obj.get("allOf").cloned() {
        let mut merged_props: Option<Obj> = None;
        let mut merged_required: Option<Vec<Value>> = None;
        for item in &items {
            if let Some(props) = get(Some(item), "properties").and_then(|p| p.as_object()) {
                let mp = merged_props.get_or_insert_with(Obj::new);
                spread_into(mp, props);
            }
            if let Some(Value::Array(req)) = get(Some(item), "required") {
                let mr = merged_required.get_or_insert_with(Vec::new);
                for r in req {
                    if !mr.contains(r) {
                        mr.push(r.clone());
                    }
                }
            }
        }
        delete(obj, "allOf");
        if let Some(mp) = merged_props {
            let mut props = obj
                .get("properties")
                .and_then(|p| p.as_object())
                .cloned()
                .unwrap_or_default();
            spread_into(&mut props, &mp);
            set(obj, "properties", Value::Object(props));
        }
        if let Some(mr) = merged_required {
            let mut req = match obj.get("required") {
                Some(Value::Array(a)) => a.clone(),
                _ => Vec::new(),
            };
            req.extend(mr);
            set(obj, "required", Value::Array(req));
        }
    }
    recurse_values(obj, &mut merge_all_of);
}

fn select_best(items: &[Value]) -> usize {
    let mut best_idx = 0;
    let mut best_score = -1;
    for (i, item) in items.iter().enumerate() {
        let ty = get_str(Some(item), "type");
        let score = if ty == Some("object") || is_truthy(get(Some(item), "properties")) {
            3
        } else if ty == Some("array") || is_truthy(get(Some(item), "items")) {
            2
        } else if ty.is_some() && ty != Some("null") {
            1
        } else {
            0
        };
        if score > best_score {
            best_score = score;
            best_idx = i;
        }
    }
    best_idx
}

fn flatten_any_of_one_of(v: &mut Value) {
    let Value::Object(obj) = v else { return };
    for key in ["anyOf", "oneOf"] {
        if let Some(Value::Array(items)) = obj.get(key).cloned() {
            if !items.is_empty() {
                let non_null: Vec<Value> = items
                    .into_iter()
                    .filter(|s| is_truthy(Some(s)) && get_str(Some(s), "type") != Some("null"))
                    .collect();
                if !non_null.is_empty() {
                    let selected = non_null[select_best(&non_null)].clone();
                    delete(obj, key);
                    if let Some(sel) = selected.as_object() {
                        spread_into(obj, sel);
                    }
                }
            }
        }
    }
    recurse_values(obj, &mut flatten_any_of_one_of);
}

fn flatten_type_arrays(v: &mut Value) {
    let Value::Object(obj) = v else { return };
    if let Some(Value::Array(types)) = obj.get("type").cloned() {
        let non_null: Vec<Value> = types
            .into_iter()
            .filter(|t| t.as_str() != Some("null"))
            .collect();
        let chosen: Value = if non_null.is_empty() {
            Value::String("string".into())
        } else if non_null.len() == 1 {
            non_null[0].clone()
        } else {
            let has = |s: &str| non_null.iter().any(|t| t.as_str() == Some(s));
            let items_obj = obj.get("items").and_then(|i| i.as_object());
            if is_truthy(obj.get("properties")) && has("object") {
                Value::String("object".into())
            } else if items_obj
                .map(|i| !i.is_empty() && is_truthy(i.get("type")))
                .unwrap_or(false)
                && has("array")
            {
                Value::String("array".into())
            } else if has("string") {
                Value::String("string".into())
            } else if has("number") {
                Value::String("number".into())
            } else if has("integer") {
                Value::String("integer".into())
            } else if has("boolean") {
                Value::String("boolean".into())
            } else {
                non_null[0].clone()
            }
        };
        set(obj, "type", chosen);
    }
    recurse_values(obj, &mut flatten_type_arrays);
}

fn ensure_object_type(v: &mut Value) {
    let Value::Object(obj) = v else { return };
    if is_truthy(obj.get("properties")) && !is_truthy(obj.get("type")) {
        set(obj, "type", Value::String("object".into()));
    }
    let keys: Vec<String> = obj.keys().cloned().collect();
    for k in keys {
        let Some(val) = obj.get_mut(&k) else { continue };
        if !is_obj(val) {
            continue;
        }
        if k == "properties" && val.is_object() {
            let sub_keys: Vec<String> = val.as_object().unwrap().keys().cloned().collect();
            for sk in sub_keys {
                if let Some(sub) = val.as_object_mut().unwrap().get_mut(&sk) {
                    ensure_object_type(sub);
                }
            }
        } else {
            ensure_object_type(val);
        }
    }
}

fn convert_prefix_items(v: &mut Value) {
    let Value::Object(obj) = v else { return };
    if let Some(Value::Array(items)) = obj.get("prefixItems").cloned() {
        if !items.is_empty() {
            let variants: Vec<Value> = items
                .into_iter()
                .filter(|s| is_truthy(Some(s)) && get_str(Some(s), "type") != Some("null"))
                .collect();
            if !is_truthy(obj.get("items")) && variants.len() == 1 {
                set(obj, "items", variants[0].clone());
            } else if !is_truthy(obj.get("items")) && variants.len() > 1 {
                set(
                    obj,
                    "items",
                    obj_of(vec![("anyOf", Value::Array(variants))]),
                );
            }
            delete(obj, "prefixItems");
        }
    }
    recurse_values(obj, &mut convert_prefix_items);
}

fn fix_array_items(obj: &mut Obj) {
    let items = obj.get("items").cloned();
    let items_obj = items.as_ref().and_then(|i| i.as_object());
    if items_obj.map(|i| i.is_empty()).unwrap_or(true) && !matches!(items, Some(Value::Object(_)))
        || items_obj.map(|i| i.is_empty()).unwrap_or(false)
    {
        set(
            obj,
            "items",
            obj_of(vec![("type", Value::String("string".into()))]),
        );
    } else if let Some(io) = items_obj {
        if !is_truthy(io.get("type")) {
            let mut io = io.clone();
            let ty = if is_truthy(io.get("properties")) {
                "object"
            } else if is_truthy(io.get("items")) {
                "array"
            } else {
                "string"
            };
            set(&mut io, "type", Value::String(ty.into()));
            set(obj, "items", Value::Object(io));
        }
    }
}

fn ensure_array_items(v: &mut Value) {
    let Value::Object(obj) = v else { return };
    if get_str(Some(&Value::Object(obj.clone())), "type") == Some("array") {
        fix_array_items(obj);
    }
    recurse_values(obj, &mut ensure_array_items);
}

fn enforce_type_constraints(v: &mut Value) {
    let Value::Object(obj) = v else { return };
    recurse_values(obj, &mut enforce_type_constraints);
    if get_str(Some(&Value::Object(obj.clone())), "type") == Some("array") {
        delete(obj, "properties");
        delete(obj, "required");
        fix_array_items(obj);
    } else {
        delete(obj, "items");
    }
    if get_str(Some(&Value::Object(obj.clone())), "type") != Some("object") {
        delete(obj, "properties");
        delete(obj, "required");
    }
}

fn cleanup_required(v: &mut Value) {
    let Value::Object(obj) = v else { return };
    if let (Some(Value::Array(req)), Some(props)) = (
        obj.get("required").cloned(),
        obj.get("properties").and_then(|p| p.as_object()).cloned(),
    ) {
        let valid: Vec<Value> = req
            .into_iter()
            .filter(|f| f.as_str().map(|s| props.contains_key(s)).unwrap_or(false))
            .collect();
        if valid.is_empty() {
            delete(obj, "required");
        } else {
            set(obj, "required", Value::Array(valid));
        }
    }
    recurse_values(obj, &mut cleanup_required);
}

fn placeholder_props() -> Value {
    obj_of(vec![(
        "reason",
        obj_of(vec![
            ("type", Value::String("string".into())),
            (
                "description",
                Value::String("Brief explanation of why you are calling this tool".into()),
            ),
        ]),
    )])
}

fn add_placeholders(v: &mut Value) {
    let Value::Object(obj) = v else { return };
    if obj.is_empty() {
        set(obj, "type", Value::String("object".into()));
        set(obj, "properties", placeholder_props());
        set(
            obj,
            "required",
            Value::Array(vec![Value::String("reason".into())]),
        );
        return;
    }
    if get_str(Some(&Value::Object(obj.clone())), "type") == Some("object") {
        let no_props = obj
            .get("properties")
            .and_then(|p| p.as_object())
            .map(|p| p.is_empty())
            .unwrap_or(true);
        if no_props {
            set(obj, "properties", placeholder_props());
            set(
                obj,
                "required",
                Value::Array(vec![Value::String("reason".into())]),
            );
        }
    }
    recurse_values(obj, &mut add_placeholders);
}

pub fn clean_json_schema_for_antigravity(mut schema: Value) -> Value {
    if !is_obj(&schema) {
        return schema;
    }
    convert_const_to_enum(&mut schema);
    convert_enum_values_to_strings(&mut schema);
    merge_all_of(&mut schema);
    convert_prefix_items(&mut schema);
    flatten_any_of_one_of(&mut schema);
    flatten_type_arrays(&mut schema);
    ensure_object_type(&mut schema);
    ensure_array_items(&mut schema);
    remove_unsupported(&mut schema);
    cleanup_required(&mut schema);
    add_placeholders(&mut schema);
    enforce_type_constraints(&mut schema);
    schema
}

// --- normalizeGeminiContents ---
fn sanitize_function_response_payload(value: &Value) -> Value {
    match value {
        Value::Array(a) => Value::Array(a.iter().map(sanitize_function_response_payload).collect()),
        Value::Object(o) => {
            let mut out = Obj::new();
            for (k, v) in o {
                let key = if k == "$ref" { "_ref" } else { k.as_str() };
                out.insert(key.to_string(), sanitize_function_response_payload(v));
            }
            Value::Object(out)
        }
        other => other.clone(),
    }
}

fn sanitize_function_response_part(part: Value) -> Value {
    let response = get(get(Some(&part), "functionResponse"), "response").cloned();
    match response {
        Some(r) if is_obj(&r) => {
            let mut out = part.as_object().cloned().unwrap_or_default();
            let mut fr = get(Some(&part), "functionResponse")
                .and_then(|f| f.as_object())
                .cloned()
                .unwrap_or_default();
            set(&mut fr, "response", sanitize_function_response_payload(&r));
            set(&mut out, "functionResponse", Value::Object(fr));
            Value::Object(out)
        }
        _ => part,
    }
}

fn move_function_responses_last(parts: Vec<Value>) -> Vec<Value> {
    let (mut rest, mut responses): (Vec<Value>, Vec<Value>) = (Vec::new(), Vec::new());
    for p in parts {
        if is_truthy(get(Some(&p), "functionResponse")) {
            responses.push(p);
        } else {
            rest.push(p);
        }
    }
    if responses.is_empty() {
        return rest;
    }
    rest.extend(responses);
    rest
}

/// /(?:^|\/)gemini-4(?:$|[-.])/i
pub fn is_gemini4_model(model: &str) -> bool {
    let m = model.to_ascii_lowercase();
    for (i, _) in m.match_indices("gemini-4") {
        let before_ok = i == 0 || m.as_bytes()[i - 1] == b'/';
        let after = m.as_bytes().get(i + 8);
        let after_ok = after.is_none() || matches!(after, Some(b'-') | Some(b'.'));
        if before_ok && after_ok {
            return true;
        }
    }
    false
}

pub fn normalize_gemini_contents(contents: &[Value], model: &str) -> Vec<Value> {
    let fr_last = is_gemini4_model(model);
    let mut out: Vec<Value> = Vec::new();
    for c in contents {
        let role = get(Some(c), "role").cloned();
        if !is_truthy(role.as_ref()) {
            continue;
        }
        let Some(parts_arr) = get(Some(c), "parts").and_then(|p| p.as_array()) else {
            continue;
        };
        let parts: Vec<Value> = parts_arr
            .iter()
            .filter(|p| is_truthy(Some(p)) && p.as_object().map(|o| !o.is_empty()).unwrap_or(false))
            .cloned()
            .map(sanitize_function_response_part)
            .collect();
        if parts.is_empty() {
            continue;
        }
        let merge = out
            .last()
            .map(|last| get(Some(last), "role") == role.as_ref())
            .unwrap_or(false);
        if merge {
            let last = out.last_mut().unwrap();
            let mut last_parts = get(Some(last), "parts")
                .and_then(|p| p.as_array())
                .cloned()
                .unwrap_or_default();
            last_parts.extend(parts);
            if fr_last {
                last_parts = move_function_responses_last(last_parts);
            }
            if let Some(o) = last.as_object_mut() {
                set(o, "parts", Value::Array(last_parts));
            }
        } else {
            let mut o = c.as_object().cloned().unwrap_or_default();
            set(&mut o, "parts", Value::Array(parts));
            out.push(Value::Object(o));
        }
    }
    if !out.is_empty() && get_str(Some(&out[0]), "role") != Some("user") {
        out.insert(
            0,
            obj_of(vec![
                ("role", Value::String("user".into())),
                (
                    "parts",
                    Value::Array(vec![obj_of(vec![("text", Value::String("...".into()))])]),
                ),
            ]),
        );
    }
    if !out.is_empty() && get_str(Some(out.last().unwrap()), "role") == Some("model") {
        let fn_calls: Vec<Value> = get(Some(out.last().unwrap()), "parts")
            .and_then(|p| p.as_array())
            .map(|parts| {
                parts
                    .iter()
                    .filter(|p| is_truthy(get(Some(p), "functionCall")))
                    .cloned()
                    .collect()
            })
            .unwrap_or_default();
        if !fn_calls.is_empty() {
            let responses: Vec<Value> = fn_calls
                .iter()
                .map(|p| {
                    let call = get(Some(p), "functionCall").cloned().unwrap_or(Value::Null);
                    let name = get(Some(&call), "name")
                        .filter(|n| is_truthy(Some(n)))
                        .cloned()
                        .unwrap_or_else(|| Value::String("tool".into()));
                    let mut fr = Obj::new();
                    set(&mut fr, "name", name);
                    set(
                        &mut fr,
                        "response",
                        obj_of(vec![("result", Value::String("Continue.".into()))]),
                    );
                    if let Some(id) = get(Some(&call), "id").filter(|i| is_truthy(Some(i))) {
                        set(&mut fr, "id", id.clone());
                    }
                    obj_of(vec![("functionResponse", Value::Object(fr))])
                })
                .collect();
            out.push(obj_of(vec![
                ("role", Value::String("user".into())),
                ("parts", Value::Array(responses)),
            ]));
        } else {
            out.push(obj_of(vec![
                ("role", Value::String("user".into())),
                (
                    "parts",
                    Value::Array(vec![obj_of(vec![(
                        "text",
                        Value::String("Continue.".into()),
                    )])]),
                ),
            ]));
        }
    }
    out
}
