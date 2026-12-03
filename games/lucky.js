// Lucky names: a player whose name matches (case and spaces ignored) gets better dice in every
// game and mode. Set LUCKY_NAMES (comma-separated) in the environment to override the default list.
const LUCKY_NAMES = (process.env.LUCKY_NAMES || 'sayang').split(',').map(s => s.trim().toLowerCase()).filter(Boolean);
const isLucky = p => LUCKY_NAMES.includes(String(p.name || '').trim().toLowerCase());

module.exports = { isLucky };
