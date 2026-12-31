import type { Db } from '../db/db.ts';
import { toUser } from '../mappers.ts';
import type { Lang, Platform, Role, User } from '../types.ts';
import { PaychiError } from '../errors.ts';

export class UserService {
  constructor(private db: Db) {}

  /** Finds or creates the user behind a platform identity and refreshes their profile. */
  async upsert(input: { platform: Platform; platformUserId: string; displayName?: string | null; username?: string | null; language?: Lang }): Promise<User> {
    const { rows } = await this.db.query(
      `INSERT INTO users (platform, platform_user_id, display_name, username, language)
       VALUES ($1, $2, $3, $4, COALESCE($5, 'fa'))
       ON CONFLICT (platform, platform_user_id)
       DO UPDATE SET display_name = EXCLUDED.display_name, username = EXCLUDED.username
       RETURNING *`,
      [input.platform, input.platformUserId, input.displayName ?? null, input.username ?? null, input.language ?? null],
    );
    return toUser(rows[0]!);
  }

  async get(id: number): Promise<User> {
    const { rows } = await this.db.query('SELECT * FROM users WHERE id = $1', [id]);
    if (!rows[0]) throw new PaychiError('not_found', `user ${id}`);
    return toUser(rows[0]);
  }

  async findByPlatform(platform: Platform, platformUserId: string): Promise<User | null> {
    const { rows } = await this.db.query('SELECT * FROM users WHERE platform = $1 AND platform_user_id = $2', [platform, platformUserId]);
    return rows[0] ? toUser(rows[0]) : null;
  }

  /** Telegram @username (without @), case-insensitive. */
  async findByUsername(platform: Platform, username: string): Promise<User | null> {
    const { rows } = await this.db.query('SELECT * FROM users WHERE platform = $1 AND lower(username) = lower($2) ORDER BY id DESC LIMIT 1', [platform, username.replace(/^@/, '')]);
    return rows[0] ? toUser(rows[0]) : null;
  }

  async setLanguage(id: number, language: Lang): Promise<void> {
    await this.db.query('UPDATE users SET language = $2 WHERE id = $1', [id, language]);
  }

  async setPhone(id: number, phone: string): Promise<void> {
    await this.db.query('UPDATE users SET phone = $2 WHERE id = $1', [id, phone.trim().slice(0, 32)]);
  }

  async setRole(id: number, role: Role): Promise<void> {
    await this.db.query('UPDATE users SET role = $2 WHERE id = $1', [id, role]);
  }

  /** Makes exactly these platform ids operators/admins (used to sync from env config). */
  async syncStaff(platform: Platform, adminIds: string[], role: Role = 'admin'): Promise<void> {
    await this.db.query(
      `UPDATE users SET role = 'customer' WHERE platform = $1 AND role <> 'customer' AND NOT (platform_user_id = ANY($2))`,
      [platform, adminIds],
    );
    for (const pid of adminIds) {
      await this.db.query(
        `INSERT INTO users (platform, platform_user_id, role) VALUES ($1, $2, $3)
         ON CONFLICT (platform, platform_user_id) DO UPDATE SET role = EXCLUDED.role`,
        [platform, pid, role],
      );
    }
  }

  async staff(platform?: Platform): Promise<User[]> {
    const { rows } = await this.db.query(
      `SELECT * FROM users WHERE role IN ('operator','admin') AND ($1::text IS NULL OR platform = $1) ORDER BY id`,
      [platform ?? null],
    );
    return rows.map(toUser);
  }

  async isStaff(id: number): Promise<boolean> {
    const u = await this.get(id).catch(() => null);
    return !!u && (u.role === 'operator' || u.role === 'admin') && !u.blocked;
  }

  async assertStaff(id: number): Promise<User> {
    const user = await this.get(id);
    if (user.role !== 'operator' && user.role !== 'admin') throw new PaychiError('forbidden', 'operator only');
    return user;
  }
}
