const { redactSecrets } = require('./privacy');

function text(limit = 400) {
  return { schema: { type: 'string' }, read(value) {
    if (typeof value !== 'string' || value.length > limit) throw new Error('Expected bounded text.');
    const result = redactSecrets(value).replace(/[\p{Cc}\p{Cf}]/gu, ' ').trim();
    if (!result) throw new Error('Expected nonempty text.');
    return result;
  } };
}

function choice(...values) {
  return { schema: { type: 'string', enum: values }, read(value) {
    if (!values.includes(value)) throw new Error('Unexpected category.');
    return value;
  } };
}

function number(type, min, max) {
  return { schema: { type }, read(value) {
    if (!Number.isFinite(value) || value < min || value > max ||
        (type === 'integer' && !Number.isInteger(value))) {
      throw new Error('Unexpected numeric value.');
    }
    return value;
  } };
}

function list(item, max, min = 0) {
  return { schema: { type: 'array', items: item.schema }, read(value) {
    if (!Array.isArray(value) || value.length > max || value.length < min) {
      throw new Error('Unexpected list size.');
    }
    return value.map((entry) => item.read(entry));
  } };
}

function object(fields) {
  const required = Object.keys(fields);
  return {
    schema: {
      type: 'object',
      properties: Object.fromEntries(required.map((key) => [key, fields[key].schema])),
      required,
      additionalProperties: false,
    },
    read(value) {
      if (!value || typeof value !== 'object' || Array.isArray(value) ||
          Object.keys(value).length !== required.length ||
          required.some((key) => !Object.hasOwn(value, key))) {
        throw new Error('Unexpected response fields.');
      }
      return Object.fromEntries(required.map((key) => [key, fields[key].read(value[key])]));
    },
  };
}

async function generateVerified(client, { instruction, context, shape, consent }) {
  const result = await client.generate({ instruction, context, schema: shape.schema, consent });
  try {
    return shape.read(result);
  } catch {
    throw new Error('The AI provider returned a response that did not match the required format. Try again.');
  }
}

module.exports = { choice, generateVerified, list, number, object, text };
