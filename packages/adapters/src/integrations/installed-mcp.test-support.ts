export function linkedMcpInstall<Install extends { id: string; source: string }>(install: Install) {
  return { ...install, userId: "user-1", mcpServers: [{ id: `server-${install.id}` }] };
}

export function installedMcpAssignments(installs: Array<{ id: string; source: string }>) {
  return {
    mcpServer: { findFirst: async () => null },
    botMcpServer: {
      findFirst: async ({
        where,
      }: {
        where: { botId: string; serverId: string; spaceId: string; userId: string };
      }) => {
        const install = installs.find((item) => `server-${item.id}` === where.serverId);
        if (
          !install ||
          where.spaceId !== "space-1" ||
          where.userId !== "user-1" ||
          where.botId !== "bot-1"
        )
          return null;
        return {
          allowAllTools: true,
          allowedTools: [],
          server: {
            id: where.serverId,
            installId: install.id,
            endpoint: install.source,
            transport: "streamable_http",
            userId: where.userId,
            revision: 1,
            enabled: true,
            secretId: null,
          },
        };
      },
    },
  };
}
