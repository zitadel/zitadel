import { type BaseLayoutProps } from 'fumadocs-ui/layouts/shared';
import { BookOpen, Code2, Server } from 'lucide-react';

export const baseOptions: BaseLayoutProps = {
  nav: {
    title: 'ZITADEL Docs',
  },
  links: [
    {
      text: 'Guides',
      url: '/',
      active: 'nested-url',
      icon: <BookOpen />,
    },
    {
      text: 'APIs',
      url: '/apis/introduction',
      active: 'nested-url',
      icon: <Code2 />,
    },
  ],
  githubUrl: 'https://github.com/zitadel/zitadel',
};
