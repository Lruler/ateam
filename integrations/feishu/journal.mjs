import { DatabaseSync } from 'node:sqlite';

export class Journal {
  constructor(path) {
    this.db = new DatabaseSync(path);
    try {
      this.db.exec(
        'PRAGMA locking_mode=EXCLUSIVE; PRAGMA busy_timeout=0; BEGIN EXCLUSIVE;' +
          'CREATE TABLE IF NOT EXISTS inbox (' +
          'sequence INTEGER PRIMARY KEY, event_key TEXT UNIQUE NOT NULL, topic_key TEXT NOT NULL,' +
          'payload TEXT NOT NULL, next_at INTEGER NOT NULL DEFAULT 0,' +
          'attempts INTEGER NOT NULL DEFAULT 0, outcome TEXT);' +
          'CREATE INDEX IF NOT EXISTS pending_inbox ON inbox(next_at, sequence) WHERE outcome IS NULL;' +
          'CREATE TABLE IF NOT EXISTS topics (' +
          'topic_key TEXT PRIMARY KEY, data TEXT NOT NULL, checked_at INTEGER NOT NULL DEFAULT 0,' +
          'outcome TEXT);' +
          'CREATE INDEX IF NOT EXISTS active_topics ON topics(checked_at) WHERE outcome IS NULL;' +
          'CREATE TABLE IF NOT EXISTS agent_answers (' +
          'request_key TEXT PRIMARY KEY, source TEXT NOT NULL, after_seq INTEGER NOT NULL,' +
          'checked_at INTEGER NOT NULL DEFAULT 0, selected TEXT, outcome TEXT,' +
          'created_at INTEGER NOT NULL DEFAULT 0, first_attempt_at INTEGER);' +
          'CREATE INDEX IF NOT EXISTS pending_answers ON agent_answers(checked_at) WHERE outcome IS NULL;' +
          'CREATE TABLE IF NOT EXISTS quoted_reply_streams (' +
          'stream_key TEXT PRIMARY KEY, source TEXT NOT NULL, after_seq INTEGER NOT NULL,' +
          'checked_at INTEGER NOT NULL DEFAULT 0, last_prompt_at INTEGER NOT NULL);' +
          'CREATE INDEX IF NOT EXISTS due_quoted_reply_streams ON quoted_reply_streams(checked_at);' +
          'CREATE TABLE IF NOT EXISTS quoted_reply_routes (' +
          'prompt_id TEXT PRIMARY KEY, stream_key TEXT NOT NULL, request_key TEXT NOT NULL,' +
          'source TEXT NOT NULL, after_seq INTEGER NOT NULL);',
      );
      // Earlier installations did not record the first attempt; selected replies may have reached Feishu.
      const columns = this.db.prepare('PRAGMA table_info(agent_answers)').all();
      if (!columns.some((column) => column.name === 'first_attempt_at')) {
        this.db.exec(
          'ALTER TABLE agent_answers ADD COLUMN first_attempt_at INTEGER;' +
            'ALTER TABLE agent_answers ADD COLUMN created_at INTEGER NOT NULL DEFAULT 0;' +
            "UPDATE agent_answers SET outcome='needs_reconciliation' WHERE selected IS NOT NULL AND outcome IS NULL;",
        );
      }
      this.db.exec('COMMIT');
    } catch (error) {
      this.db.close();
      throw error;
    }
  }

  close() {
    this.db.close();
  }

  accept(event) {
    const result = this.db
      .prepare('INSERT OR IGNORE INTO inbox(event_key,topic_key,payload) VALUES(?,?,?)')
      .run(event.key, event.topicKey, JSON.stringify(event));
    return result.changes === 1;
  }

  materialize(event) {
    this.db
      .prepare('UPDATE inbox SET payload=? WHERE event_key=? AND outcome IS NULL')
      .run(JSON.stringify(event), event.key);
  }

  pending(now, limit) {
    return this.db
      .prepare(
        'SELECT sequence, payload, attempts FROM inbox AS item ' +
          'WHERE outcome IS NULL AND next_at <= ? AND NOT EXISTS (' +
          'SELECT 1 FROM inbox AS before WHERE before.topic_key = item.topic_key ' +
          'AND before.sequence < item.sequence AND before.outcome IS NULL' +
          ') ORDER BY next_at, sequence LIMIT ?',
      )
      .all(now, limit);
  }

  finish(sequence, outcome) {
    this.db
      .prepare("UPDATE inbox SET outcome=?, payload='' WHERE sequence=?")
      .run(outcome, sequence);
  }

  retry(sequence, nextAt) {
    this.db
      .prepare('UPDATE inbox SET next_at=?, attempts=attempts+1 WHERE sequence=?')
      .run(nextAt, sequence);
  }

  getTopic(key) {
    const row = this.db.prepare('SELECT data FROM topics WHERE topic_key=?').get(key);
    return row && JSON.parse(row.data);
  }

  saveTopic(topic) {
    this.db
      .prepare(
        'INSERT INTO topics(topic_key,data) VALUES(?,?) ON CONFLICT(topic_key) DO UPDATE SET data=excluded.data',
      )
      .run(topic.key, JSON.stringify(topic));
  }

  dueTopics(now, limit) {
    return this.db
      .prepare(
        'SELECT data FROM topics WHERE outcome IS NULL AND checked_at <= ? ORDER BY checked_at LIMIT ?',
      )
      .all(now, limit)
      .map((row) => JSON.parse(row.data));
  }

  scheduleTopic(key, nextAt, outcome = null) {
    this.db
      .prepare('UPDATE topics SET checked_at=?, outcome=? WHERE topic_key=?')
      .run(nextAt, outcome, key);
  }

  expectAnswer(key, source, afterSeq, createdAt) {
    this.db
      .prepare(
        'INSERT OR IGNORE INTO agent_answers(request_key,source,after_seq,created_at) VALUES(?,?,?,?)',
      )
      .run(key, JSON.stringify(source), afterSeq, createdAt);
  }

  dueAnswers(now, limit) {
    return this.db
      .prepare(
        'SELECT request_key AS key,source,after_seq AS afterSeq,selected,' +
          'created_at AS createdAt,first_attempt_at AS firstAttemptAt FROM agent_answers ' +
          'WHERE outcome IS NULL AND checked_at <= ? ORDER BY checked_at,rowid LIMIT ?',
      )
      .all(now, limit)
      .map((row) => ({ ...row, source: JSON.parse(row.source) }));
  }

  trackQuotedReply({ key, streamKey, source, afterSeq, createdAt, replacePending = false }) {
    this.transaction(() => {
      const data = JSON.stringify(source);
      const inserted = this.db
        .prepare(
          'INSERT OR IGNORE INTO quoted_reply_routes(prompt_id,stream_key,request_key,source,after_seq) ' +
            'VALUES(?,?,?,?,?)',
        )
        .run(source.promptId, streamKey, key, data, afterSeq);
      if (inserted.changes) {
        // A prompt can be replayed after the stream cursor has passed it. Existing
        // outbound keys still deduplicate the messages we have already collected.
        this.db
          .prepare(
            'INSERT INTO quoted_reply_streams(stream_key,source,after_seq,last_prompt_at) VALUES(?,?,?,?) ' +
              'ON CONFLICT(stream_key) DO UPDATE SET after_seq=MIN(after_seq,excluded.after_seq), ' +
              'checked_at=0,last_prompt_at=MAX(last_prompt_at,excluded.last_prompt_at)',
          )
          .run(streamKey, data, afterSeq, createdAt);
      }
      if (replacePending) this.finishAnswer(key, 'tracked');
    });
  }

  dueQuotedReplyStreams(now, limit) {
    return this.db
      .prepare(
        'SELECT stream_key AS key,source,after_seq AS afterSeq,last_prompt_at AS lastPromptAt ' +
          'FROM quoted_reply_streams WHERE checked_at<=? ORDER BY checked_at,rowid LIMIT ?',
      )
      .all(now, limit)
      .map((row) => ({ ...row, source: JSON.parse(row.source) }));
  }

  quotedReplyRoute(streamKey, promptId) {
    const row = this.db
      .prepare(
        'SELECT request_key AS key,source,after_seq AS afterSeq FROM quoted_reply_routes ' +
          'WHERE prompt_id=? AND stream_key=?',
      )
      .get(promptId, streamKey);
    return row && { ...row, source: JSON.parse(row.source) };
  }

  recordQuotedReplies(streamKey, replies, afterSeq, nextAt, now) {
    this.transaction(() => {
      const insert = this.db.prepare(
        'INSERT OR IGNORE INTO agent_answers(request_key,source,after_seq,selected,created_at) VALUES(?,?,?,?,?)',
      );
      for (const reply of replies) {
        insert.run(reply.key, JSON.stringify(reply.source), reply.seq, reply.text, now);
      }
      this.scheduleQuotedReplyStream(streamKey, afterSeq, nextAt);
    });
  }

  scheduleQuotedReplyStream(key, afterSeq, nextAt) {
    this.db
      .prepare('UPDATE quoted_reply_streams SET after_seq=?,checked_at=? WHERE stream_key=?')
      .run(afterSeq, nextAt, key);
  }

  transaction(write) {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      write();
      this.db.exec('COMMIT');
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }

  selectAnswer(key, text) {
    this.db.prepare('UPDATE agent_answers SET selected=? WHERE request_key=?').run(text, key);
  }

  recordAnswerAttempt(key, now) {
    this.db
      .prepare(
        'UPDATE agent_answers SET first_attempt_at=COALESCE(first_attempt_at,?) WHERE request_key=?',
      )
      .run(now, key);
  }

  rejectAnswer(key, reason) {
    // Even a definitive denial on a later try cannot tell us whether an earlier send succeeded.
    const held = this.db
      .prepare(
        "UPDATE agent_answers SET outcome='needs_reconciliation',source=json_set(source,'$.reconciliationReason',?) " +
          'WHERE request_key=? AND first_attempt_at IS NOT NULL',
      )
      .run(reason, key);
    if (!held.changes) this.finishAnswer(key, reason);
  }

  scheduleAnswer(key, afterSeq, nextAt) {
    this.db
      .prepare('UPDATE agent_answers SET after_seq=?, checked_at=? WHERE request_key=?')
      .run(afterSeq, nextAt, key);
  }

  finishAnswer(key, outcome) {
    this.db
      .prepare("UPDATE agent_answers SET outcome=?, selected=NULL, source='' WHERE request_key=?")
      .run(outcome, key);
  }
}
