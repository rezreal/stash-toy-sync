// One scene's details from stash's GraphQL, for a scene that plays outside
// stash's scene page (stash-webxr's in-VR player): what the scene page's
// props would carry (src/player/ToySyncSlot.tsx StashScene): interactive,
// title, custom fields (the stored mapping), the first file's fingerprints
// (TCode Player's per-file maps) and the tags (the edging tag).
import type { StashScene } from "../player/ToySyncSlot.tsx";
import { graphqlRequest, type GraphQLOptions } from "./graphql.ts";

const FIND = `query ToySyncScene($id: ID!) {
  findScene(id: $id) {
    id title interactive custom_fields
    files { id fingerprints { type value } }
    tags { name aliases }
  }
}`;

/** the scene, or undefined when stash doesn't know it; rejects on request errors */
export async function fetchScene(sceneId: string, opts: GraphQLOptions = {}): Promise<StashScene | undefined> {
  const data = await graphqlRequest<{ findScene?: StashScene | null }>(FIND, { id: sceneId }, opts);
  return data.findScene ?? undefined;
}
