// lib/db/connections.js
// Per-module database connection factory.
// Each module gets an isolated Neon SQL client pointing to its own database.
// NO cross-module SQL access is possible through these connections.
// NOTE: this file lives outside api/ so Vercel does NOT build it as a serverless function.
'use strict';

const { neon } = require('@neondatabase/serverless');

// All connection strings come from environment variables only.
// No credentials are hardcoded in this file.
function requireEnv(name) {
  const val = process.env[name];
  if (val) return val;
  // Fall back to DATABASE_URL for the inventory database only (backward compat)
  if (name === 'INVENTORY_DATABASE_URL' && process.env.DATABASE_URL) return process.env.DATABASE_URL;
  throw new Error(`Required environment variable ${name} is not set. Add it to your Vercel project environment variables.`);
}

const DB_URLS = {
  inventory: () => requireEnv('INVENTORY_DATABASE_URL'),
  clothing:  () => requireEnv('CLOTHING_DATABASE_URL'),
  paystores: () => requireEnv('PAY_STORES_DATABASE_URL'),
  jobcards:  () => requireEnv('JOBCARDS_DATABASE_URL'),
  personnel: () => requireEnv('PERSONNEL_DATABASE_URL'),
  shared:    () => requireEnv('SHARED_DATABASE_URL'),
};

// Cache one client per database name to avoid re-initialising on every request.
const _clients = {};

/**
 * Returns a tagged-template SQL client for the given module.
 * @param {'inventory'|'clothing'|'paystores'|'jobcards'|'personnel'|'shared'} module
 */
function getSql(module) {
  if (!DB_URLS[module]) throw new Error(`Unknown module: ${module}`);
  if (!_clients[module]) _clients[module] = neon(DB_URLS[module]());
  return _clients[module];
}

/** Convenience getters */
const getInventorySql  = () => getSql('inventory');
const getClothingSql   = () => getSql('clothing');
const getPayStoresSql  = () => getSql('paystores');
const getJobCardsSql   = () => getSql('jobcards');
const getPersonnelSql  = () => getSql('personnel');
const getSharedSql     = () => getSql('shared');

module.exports = {
  getSql,
  getInventorySql,
  getClothingSql,
  getPayStoresSql,
  getJobCardsSql,
  getPersonnelSql,
  getSharedSql,
  // DB_URLS exported for health checks only — returns sanitised URLs with no password
  DB_URLS: Object.fromEntries(
    Object.keys(DB_URLS).map(k => {
      try {
        return [k, (DB_URLS[k]()).replace(/:([^@]+)@/, ':***@')];
      } catch (e) {
        return [k, 'not configured'];
      }
    })
  ),
};
