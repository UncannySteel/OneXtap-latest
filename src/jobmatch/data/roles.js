import { TECH_ROLES } from './roles-tech.js';
import { BUSINESS_ROLES } from './roles-business.js';

export const ROLES_VERSION = 1;
export const GROUPS = ['engineering', 'qa', 'data', 'design', 'product', 'it', 'security', 'sales', 'customer', 'marketing', 'finance', 'people', 'operations', 'legal', 'other'];
// role: { id, label, group, titles: { positive, negative }, skills: [skillId], related: [{ id, tier: 'secondary'|'adjacent' }] }
export const ROLES = [...TECH_ROLES, ...BUSINESS_ROLES];
