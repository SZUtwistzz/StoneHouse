import { AuthSourceError, type CodeHostAdapter, type CodeProfile, type CodeRepo, type ConnectionHandle } from '../types.js';

export interface MockGithubConfig {
  profile?: CodeProfile;
  repos?: CodeRepo[];
  notFound?: boolean;
}

/** GitHub stand-in: profile and public repos come from the connection config (editable via dev routes). */
export class MockGithubAdapter implements CodeHostAdapter {
  readonly kind = 'code' as const;

  private cfg(conn: ConnectionHandle): MockGithubConfig {
    return conn.config as MockGithubConfig;
  }

  async getProfile(conn: ConnectionHandle): Promise<CodeProfile> {
    const c = this.cfg(conn);
    if (c.notFound || !c.profile) throw new AuthSourceError(`mock: user ${conn.externalAccountId} not found`, 'AUTH_REVOKED');
    return c.profile;
  }

  async listPublicRepos(conn: ConnectionHandle): Promise<CodeRepo[]> {
    if (this.cfg(conn).notFound) throw new AuthSourceError('mock: user not found', 'AUTH_REVOKED');
    return this.cfg(conn).repos ?? [];
  }
}
