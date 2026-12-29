import { ReactNode } from 'react';
import { DocsLayout } from 'fumadocs-ui/layouts/docs';
import { baseOptions } from '@/lib/layout.shared';
import { getDocsTree, getSidebarTree } from '@/lib/docs-tree';
import { VersionSelector } from '@/components/version-selector';

export default async function Layout(props: { children: ReactNode; params: Promise<{ slug?: string[] }> }) {
  const params = await props.params;
  const tree = getSidebarTree(getDocsTree(params.slug));

  return (
    <DocsLayout
      tree={tree}
      {...baseOptions()}
      sidebar={{
        banner: (
          // fumadocs renders the banner inside a children array, so it needs a key.
          <VersionSelector key="version-selector" />
        ),
      }}
    >
      {props.children}
    </DocsLayout>
  );
}
