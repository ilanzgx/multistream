export const API_CONFIG = {
  twitch: {
    clientId: "kimne78kx3ncx6brgo4mv6wki5h1ko",
    gqlUrl: "https://gql.twitch.tv/gql",
  },
  kick: {
    searchUrl: "https://kick.com/api/search?searched_word=",
    apiBaseUrl: "https://kick.com/api/v2/channels",
    apiV1BaseUrl: "https://kick.com/api/v1/channels",
    apiV1Url: (channel: string) =>
      `https://kick.com/api/v1/channels/${encodeURIComponent(channel)}`,
    apiV2Url: (channel: string) =>
      `https://kick.com/api/v2/channels/${encodeURIComponent(channel)}`,
    messagesUrl: (channelId: number) => `https://kick.com/api/v2/channels/${channelId}/messages`,
    chatroomUrl: (channel: string) =>
      `https://kick.com/api/v2/channels/${encodeURIComponent(channel)}/chatroom`,
    channelUserUrl: (channel: string, username: string) =>
      `https://kick.com/api/v2/channels/${encodeURIComponent(channel)}/users/${encodeURIComponent(username)}`,
    emotesUrl: (channel: string) => `https://kick.com/emotes/${encodeURIComponent(channel)}`,
    livestreamsUrl: "https://web.kick.com/api/v1/livestreams",
    subcategoryUrl: (slug: string) =>
      `https://kick.com/api/v1/subcategories/${encodeURIComponent(slug)}`,
    featuredUrl: "https://kick.com/stream/featured-livestreams",
  },
  sevenTv: {
    globalEmotesUrl: "https://7tv.io/v3/emote-sets/global",
    twitchUserEmotesUrl: (userId: string) =>
      `https://7tv.io/v3/users/twitch/${encodeURIComponent(userId)}`,
    kickUserEmotesUrl: (channelSlug: string) =>
      `https://7tv.io/v3/users/kick/${encodeURIComponent(channelSlug)}`,
  },
  bttv: {
    globalEmotesUrl: "https://api.betterttv.net/3/cached/emotes/global",
    twitchUserEmotesUrl: (userId: string) =>
      `https://api.betterttv.net/3/cached/users/twitch/${encodeURIComponent(userId)}`,
  },
  decapi: {
    twitchIdUrl: (username: string) =>
      `https://decapi.me/twitch/id/${encodeURIComponent(username)}`,
    twitchAvatarUrl: (username: string) =>
      `https://decapi.me/twitch/avatar/${encodeURIComponent(username)}`,
  },
};

export const REFRESH_CONFIG = {
  interval: 60000, // 60s
  suggestionsInterval: 300000, // 5m (300,000ms)
  maxKickPages: 8,
  suggestionsLimit: 150,
};
