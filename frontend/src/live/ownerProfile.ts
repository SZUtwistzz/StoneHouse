import { createContext, useContext } from 'react';

/**
 * View-only owner details already returned by /v1/auth/session in SessionGate, shared with the
 * shell (greeting, account row) so no component needs another session request.
 */
const profile = createContext<{ displayName: string | null }>({ displayName: null });
export const OwnerProfile = profile.Provider;
export const useOwnerProfile = () => useContext(profile);
