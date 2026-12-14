import { describe, expect, it } from 'vitest';
import {
  CompleteEmbeddedProfileSetupInputSchema,
  EmbeddedProfileSetupResponseSchema,
} from '../src/api/user.js';
import { apiPaths } from '../src/api/paths.js';

describe('embedded profile setup contract', () => {
  it('sends one addressable username, including Chinese text', () => {
    expect(CompleteEmbeddedProfileSetupInputSchema.parse({ name: '小满_1' })).toEqual({
      name: '小满_1',
    });
    expect(CompleteEmbeddedProfileSetupInputSchema.parse({ name: 'Cafe\u0301' })).toEqual({
      name: 'Café',
    });
    for (const input of [
      { name: '123' },
      { name: '小 满' },
      { name: '小/满' },
      { name: '小\u3164满' },
      { name: '\u{11DB0}' },
      { name: 'Alice', display_name: 'Another name' },
      { name: 'Alice', user_id: 'someone-else' },
      { name: 'Alice', required: false },
    ])
      expect(CompleteEmbeddedProfileSetupInputSchema.safeParse(input).success).toBe(false);
  });

  it('requires explicit durable status and preserves the current viewer', () => {
    const user = {
      id: 'u1',
      name: 'Alice',
      display_name: 'Alice',
      avatar_url: null,
      created_at: 1,
      updated_at: 2,
    };
    expect(EmbeddedProfileSetupResponseSchema.parse({ required: false, user })).toEqual({
      required: false,
      user,
    });
    expect(EmbeddedProfileSetupResponseSchema.safeParse({ user }).success).toBe(false);
    expect(apiPaths.embeddedProfileSetup).toBe('/api/me/embedded-profile-setup');
  });
});
