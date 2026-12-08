import {
  settingsRoutes,
  type AccountFolderResponse,
  type DataFolderResponse,
  type SettingsResponse,
} from "@rooms/shared";
import { Hono } from "hono";
import { z } from "zod";
import { checkAccountFolder, describeDataFolder, revealDataFolder } from "../../settings/folders";
import { InvalidSettings } from "../../settings/settings";
import type { AppContext } from "../context";
import { invalid } from "../errors";

const folderBody = z.object({ path: z.string().trim().min(1).max(1_000) });

/** What you chose in Settings, and the two folders that page deals with. */
export function settingRoutes(ctx: AppContext): Hono {
  const app = new Hono();

  app.get(settingsRoutes.settings(), (c) => c.json<SettingsResponse>({ settings: ctx.settings.read() }));

  app.patch(settingsRoutes.settings(), async (c) => {
    const patch: unknown = await c.req.json().catch(() => null);

    try {
      return c.json<SettingsResponse>({ settings: ctx.settings.update(patch) });
    } catch (error) {
      if (error instanceof InvalidSettings) throw invalid(error.message);
      throw error;
    }
  });

  app.post(settingsRoutes.accountFolder(), async (c) => {
    const parsed = folderBody.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) throw invalid("Type the path of the account's folder.");

    return c.json<AccountFolderResponse>(await checkAccountFolder(parsed.data.path));
  });

  app.get(settingsRoutes.dataFolder(), async (c) =>
    c.json<DataFolderResponse>(await describeDataFolder(ctx.config.dataDir)),
  );

  app.post(settingsRoutes.revealDataFolder(), (c) => {
    revealDataFolder(ctx.config.dataDir);
    return c.body(null, 204);
  });

  return app;
}
