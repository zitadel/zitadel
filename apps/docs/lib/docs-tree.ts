import type * as PageTree from 'fumadocs-core/page-tree';
import { getAllDocPages, source, versionSource } from '@/lib/source';
import { buildCustomTree } from '@/lib/custom-tree';
import rawVersions from '@/content/versions.json';

type DocVersion = { param: string };

const versions = rawVersions as DocVersion[];
const versionParams = new Set(versions.map((version) => version.param));

const labelsMap = new Map<string, string>();
for (const page of getAllDocPages()) {
  if (page.data.sidebar_label) {
    labelsMap.set(page.url, page.data.sidebar_label);
  }
}

const latestTree = buildCustomTree(source.pageTree, { labels: labelsMap });
const versionTreeCache = new Map<string, PageTree.Root>();

function getVersionTree(currentVersion: string): PageTree.Root {
  const cached = versionTreeCache.get(currentVersion);
  if (cached) return cached;

  const children = (versionSource.pageTree as any).children || [];
  const versionFolder = children.find((node: any) => {
    if (node.type !== 'folder') return false;
    if (node.index?.url && node.index.url.includes(`/${currentVersion}`)) return true;
    return Boolean(node.children?.[0]?.url?.includes(`/${currentVersion}`));
  });

  const tree = versionFolder
    ? buildCustomTree(
        {
          name: versionFolder.name,
          children: versionFolder.children,
        } as any,
        {
          stripPrefix: `/${currentVersion}`,
          labels: labelsMap,
        },
      )
    : buildCustomTree(versionSource.pageTree, { labels: labelsMap });

  versionTreeCache.set(currentVersion, tree);
  return tree;
}

/** The full page tree (with descriptions) of the docs version a page belongs to. */
export function getDocsTree(slug: string[] | undefined): PageTree.Root {
  const first = slug?.[0];
  const currentVersion = first && versionParams.has(first) ? first : 'latest';
  return currentVersion === 'latest' ? latestTree : getVersionTree(currentVersion);
}

/*
 * The sidebar tree goes to the browser inside every page's HTML (the
 * layout's RSC payload), so it carries only what the sidebar renders.
 * Fumadocs' nodes also hold each page's description and file ref ($id,
 * $ref), which the sidebar never shows: with ~1,100 pages they were about
 * two thirds of each page's ~640 KB of HTML, and every byte of it is read
 * from the CDN's origin again on each cache miss (Vercel Fast Origin
 * Transfer and ISR reads). The page footer, the one client part that shows
 * descriptions, gets its two items from the server instead (getFooterItems).
 */
const sidebarTreeCache = new WeakMap<PageTree.Root, PageTree.Root>();

function slimNode(node: PageTree.Node): PageTree.Node {
  if (node.type === 'page') return slimItem(node);
  if (node.type === 'separator') {
    const separator: PageTree.Separator = { type: 'separator' };
    if (node.name !== undefined) separator.name = node.name;
    if (node.icon !== undefined) separator.icon = node.icon;
    return separator;
  }
  const folder: PageTree.Folder = {
    type: 'folder',
    name: node.name,
    children: node.children.map(slimNode),
  };
  if (node.index) folder.index = slimItem(node.index);
  if (node.icon !== undefined) folder.icon = node.icon;
  if (node.defaultOpen !== undefined) folder.defaultOpen = node.defaultOpen;
  if (node.collapsible !== undefined) folder.collapsible = node.collapsible;
  if (node.root !== undefined) {
    folder.root = node.root;
    // Root folders become sidebar tabs, which show their description.
    if (node.description !== undefined) folder.description = node.description;
  }
  return folder;
}

function slimItem(item: PageTree.Item): PageTree.Item {
  const slim: PageTree.Item = { type: 'page', name: item.name, url: item.url };
  if (item.external !== undefined) slim.external = item.external;
  if (item.icon !== undefined) slim.icon = item.icon;
  return slim;
}

export function getSidebarTree(tree: PageTree.Root): PageTree.Root {
  const cached = sidebarTreeCache.get(tree);
  if (cached) return cached;
  const slim: PageTree.Root = { name: tree.name, children: tree.children.map(slimNode) };
  sidebarTreeCache.set(tree, slim);
  return slim;
}

type FooterItem = Pick<PageTree.Item, 'name' | 'description' | 'url'>;

/** The previous and next pages for the footer, in the order Fumadocs' footer lists them. */
export function getFooterItems(
  tree: PageTree.Root,
  url: string,
): { previous?: FooterItem; next?: FooterItem } {
  const list: PageTree.Item[] = [];
  function onNode(node: PageTree.Node) {
    if (node.type === 'folder') {
      if (node.index) onNode(node.index);
      for (const child of node.children) onNode(child);
    } else if (node.type === 'page' && !node.external) {
      list.push(node);
    }
  }
  for (const child of tree.children) onNode(child);

  const idx = list.findIndex((item) => item.url === url);
  if (idx === -1) return {};
  const pick = (item: PageTree.Item | undefined): FooterItem | undefined =>
    item && { name: item.name, description: item.description, url: item.url };
  return { previous: pick(list[idx - 1]), next: pick(list[idx + 1]) };
}
