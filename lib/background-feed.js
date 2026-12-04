'use strict';

// Optional context never sits on the critical path. Exchange timestamps are left intact.
function createBackgroundFeed(specs, clock = Date.now) {
  const records = new Map();
  function warm() {
    for (const [key, spec] of Object.entries(specs)) {
      let record = records.get(key);
      if (!record) { record = { value: null, updatedAt: null, attemptedAt: null, loading: false, error: null }; records.set(key, record); }
      const wait = record.error ? Math.min(spec.ttl, 5000) : spec.ttl;
      const reference = record.error ? record.attemptedAt : record.updatedAt ?? record.attemptedAt;
      if (record.loading || (reference !== null && clock() - reference < wait)) continue;
      record.loading = true; record.attemptedAt = clock();
      Promise.resolve().then(spec.load).then(value => {
        record.value = value; record.updatedAt = clock(); record.error = null;
      }).catch(error => { record.error = String(error.message || error); })
        .finally(() => { record.loading = false; });
    }
  }
  function read() {
    const values = {}, feeds = {}, errors = [];
    for (const [key, spec] of Object.entries(specs)) {
      const record = records.get(key);
      const age = record && record.updatedAt !== null ? clock() - record.updatedAt : Infinity;
      const usable = !!record && record.value !== null && age <= (spec.maxAge || spec.ttl * 3);
      values[key] = usable ? record.value : null;
      const state = usable ? age > spec.ttl ? 'stale' : 'ready' : record && record.loading ? 'loading' : 'unavailable';
      feeds[key] = { state, updatedAt: record && record.updatedAt, refreshing: !!(record && record.loading) };
      if (state !== 'ready') errors.push(key + ':' + state);
    }
    return { values, feeds, errors };
  }
  return { warm, read };
}
module.exports = { createBackgroundFeed };
