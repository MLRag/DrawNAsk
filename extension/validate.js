/* JSON validation for Gemini replies.
   1. parseJson(text)            -> is the reply valid JSON at all?
   2. validate(schema, value)    -> does it follow the JSON Schema? Returns a list of readable errors.
   Supports the JSON Schema keywords used in this project:
   type (incl. ["string","null"]), properties, required, additionalProperties, enum,
   minLength, maxLength, pattern, minimum, maximum, items, prefixItems, minItems, maxItems, uniqueItems.
   No libraries: every rule is written out below. */
(function (root) {
  function typeOf(v) {
    if (v === null) return 'null';
    if (Array.isArray(v)) return 'array';
    if (typeof v === 'number') return Number.isInteger(v) ? 'integer' : 'number';
    return typeof v; // 'string' | 'boolean' | 'object'
  }
  function typeMatches(expected, v) {
    const actual = typeOf(v);
    return expected === actual || (expected === 'number' && actual === 'integer');
  }

  /** Check one value against one schema. Errors look like: "/Drawings/0/ID must be one of [Box-1]". */
  function validate(schema, value, path = '') {
    const errors = [];
    const at = path || '(root)';
    if (!schema || typeof schema !== 'object') return errors;

    // type
    if (schema.type) {
      const types = Array.isArray(schema.type) ? schema.type : [schema.type];
      if (!types.some(t => typeMatches(t, value))) {
        errors.push(`${at} must be ${types.join(' or ')} (got ${typeOf(value)})`);
        return errors; // other rules make no sense for the wrong type
      }
    }
    // enum
    if (schema.enum && !schema.enum.some(e => JSON.stringify(e) === JSON.stringify(value))) {
      errors.push(`${at} must be one of [${schema.enum.join(', ')}] (got ${JSON.stringify(value)})`);
    }
    // strings
    if (typeof value === 'string') {
      if (schema.minLength != null && value.length < schema.minLength) errors.push(`${at} must have at least ${schema.minLength} characters (has ${value.length})`);
      if (schema.maxLength != null && value.length > schema.maxLength) errors.push(`${at} must have at most ${schema.maxLength} characters (has ${value.length})`);
      if (schema.pattern && !new RegExp(schema.pattern).test(value)) errors.push(`${at} must match ${schema.pattern} (got ${JSON.stringify(value)})`);
    }
    // numbers
    if (typeof value === 'number') {
      if (schema.minimum != null && value < schema.minimum) errors.push(`${at} must be >= ${schema.minimum}`);
      if (schema.maximum != null && value > schema.maximum) errors.push(`${at} must be <= ${schema.maximum}`);
    }
    // arrays
    if (Array.isArray(value)) {
      if (schema.minItems != null && value.length < schema.minItems) errors.push(`${at} must have at least ${schema.minItems} items (has ${value.length})`);
      if (schema.maxItems != null && value.length > schema.maxItems) errors.push(`${at} must have at most ${schema.maxItems} items (has ${value.length})`);
      if (schema.uniqueItems && new Set(value.map(v => JSON.stringify(v))).size !== value.length) errors.push(`${at} must not contain duplicate items`);
      value.forEach((item, i) => {
        const itemSchema = schema.prefixItems?.[i] ?? schema.items; // prefixItems: a fixed schema per position
        errors.push(...validate(itemSchema, item, `${path}/${i}`));
      });
    }
    // objects
    if (typeOf(value) === 'object') {
      for (const key of schema.required || []) {
        if (!(key in value)) errors.push(`${at} is missing required field "${key}"`);
      }
      for (const [key, v] of Object.entries(value)) {
        if (schema.properties?.[key]) errors.push(...validate(schema.properties[key], v, `${path}/${key}`));
        else if (schema.additionalProperties === false) errors.push(`${at} has an unexpected field "${key}"`);
      }
    }
    return errors;
  }

  /** Parse the model's text. Returns { ok, value, error }. */
  function parseJson(text) {
    try { return { ok: true, value: JSON.parse(text) }; }
    catch (e) { return { ok: false, value: null, error: 'Reply is not valid JSON: ' + e.message }; }
  }

  /** Both steps together: { validJson, valid, value, errors }. */
  function checkReply(schema, text) {
    const p = parseJson(text);
    if (!p.ok) return { validJson: false, valid: false, value: null, errors: [p.error] };
    const errors = validate(schema, p.value);
    return { validJson: true, valid: errors.length === 0, value: p.value, errors };
  }

  const api = { validate, parseJson, checkReply };
  if (typeof module !== 'undefined') module.exports = api; else root.DEValidate = api;
})(typeof self !== 'undefined' ? self : globalThis);
