import { DurableObject } from 'cloudflare:workers';
import worker from './worker.mjs';
import { SQLiteShareStorage } from './sqlite-storage.mjs';

export class ShareStorage extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.runtime = {
      SHARE_ADMIN_TOKEN: env.SHARE_ADMIN_TOKEN,
      SHARES: new SQLiteShareStorage(ctx.storage),
    };
  }

  fetch(request) {
    return worker.fetch(request, this.runtime);
  }
}

export default {
  fetch(request, env) {
    return env.SHARE_STORAGE.getByName('photo-shares').fetch(request);
  },
};
