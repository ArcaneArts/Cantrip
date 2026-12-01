import { infiniteQueryOptions } from "@tanstack/react-query";
import { getConversationCatalog } from "@/lib/api/conversations";

export function activeConversationCatalogOptions(projectId: string) {
  return infiniteQueryOptions({
    queryKey: ["chats", projectId, "conversations", "active"],
    initialPageParam: undefined as string | undefined,
    queryFn: ({ pageParam }) =>
      getConversationCatalog(projectId, {
        state: "active",
        limit: 50,
        cursor: pageParam,
      }),
    getNextPageParam: (page) => page.nextCursor ?? undefined,
    staleTime: 3_000,
  });
}
