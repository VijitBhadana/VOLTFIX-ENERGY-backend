import { Injectable, Logger } from '@nestjs/common';
import { DatabaseService } from '../database/database.service';

export interface Note {
  kind: string;
  title: string;
  body?: string;
}

/** The bell: messages kept for a user, or for the admin (user_id null). Saving one never fails the request it belongs to. */
@Injectable()
export class NotificationsService {
  private readonly logger = new Logger('Notifications');

  constructor(private readonly db: DatabaseService) {}

  async toUsers(userIds: string[], note: Note): Promise<void> {
    if (!userIds.length) return;
    await this.save('insert into notifications (user_id, kind, title, body) select unnest($1::uuid[]), $2::text, $3::text, $4::text', [userIds, note.kind, note.title, note.body ?? '']);
  }

  /** `about`: the person the admin can open from it. */
  async toAdmin(note: Note, about: string | null = null): Promise<void> {
    await this.save('insert into notifications (user_id, kind, title, body, about) values (null, $1, $2, $3, $4)', [note.kind, note.title, note.body ?? '', about]);
  }

  /** The newest 20 and how many are unread. `userId` null = the admin's. */
  async list(userId: string | null) {
    const { rows } = await this.db.query(
      `select id::text, kind, title, body, about, created_at as "createdAt", read_at is not null as read
         from notifications n where user_id is not distinct from $1 order by n.id desc limit 20`,
      [userId],
    );
    const { rows: count } = await this.db.query<{ n: number }>('select count(*)::int as n from notifications where user_id is not distinct from $1 and read_at is null', [userId]);
    return { unread: count[0].n, rows };
  }

  /** Marks everything up to `upTo` as read, so one that arrived meanwhile stays unread. */
  async read(userId: string | null, upTo: string): Promise<void> {
    await this.db.query('update notifications set read_at = now() where user_id is not distinct from $1 and read_at is null and id <= $2::bigint', [userId, upTo]);
  }

  private async save(sql: string, params: unknown[]): Promise<void> {
    try {
      await this.db.query(sql, params);
    } catch (e) {
      this.logger.error(`could not save a notification: ${(e as Error).message}`);
    }
  }
}
