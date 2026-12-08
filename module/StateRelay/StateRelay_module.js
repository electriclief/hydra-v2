/**
 * @module StateRelay
 * @description A module that OWNS its own data and publishes a RELAY object into state.
 *              It is the worked example for train 6f458e35: the module tracks source,
 *              destination and progress; state carries only metadata and a resolver.
 *
 *   node_state.copy_via_module.Copy_meta_data_and_progress_resolver_object
 *   node_state.database.pointer_to_huge_db_file_or_resolver
 *
 * The fold (node_state -> lan_state) is deliberately NOT here: it is a Phoenix cycle
 * entry, POST /api/fold, registered in the LAN book as `relay.fold`.
 */
import { startRelayServer } from './server/main.js';

export { startRelayServer };

export const PATHS = {
  copy: 'node_state.copy_via_module.Copy_meta_data_and_progress_resolver_object',
  database: 'node_state.database.pointer_to_huge_db_file_or_resolver',
  services: (ref) => `lan_state.pc_node_${ref}.services`,
  verdict: (ref) => `lan_state.pc_node_${ref}.verdict`,
  errors: 'lan_state.errors',
};
