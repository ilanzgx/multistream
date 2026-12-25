import { assert, type QaSuite } from "../types";

export const platformsSuite: QaSuite = {
  id: "06-platforms",
  title: "External Platforms (--online)",
  onlineOnly: true,
  tests: [
    {
      name: "active online connectivity and platform auth states respond cleanly",
      run: async (ctx) => {
        const online = await ctx.client.invokeTauri<boolean>("check_network_connectivity");
        assert(online === true, "Machine must be online to run --online suite");

        const [twitchAuth, kickAuth, ytAuth] = await ctx.measure("platform auth states (3x)", () =>
          Promise.all([
            ctx.client.invokeTauri<Record<string, unknown>>("twitch_get_auth_state"),
            ctx.client.invokeTauri<Record<string, unknown>>("kick_get_auth_state"),
            ctx.client.invokeTauri<Record<string, unknown>>("youtube_get_auth_state"),
          ])
        );
        assert(
          Boolean(twitchAuth && kickAuth && ytAuth),
          "All 3 platform auth states must resolve"
        );
      },
    },
  ],
};
