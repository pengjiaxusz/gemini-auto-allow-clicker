import { render } from 'preact';
import type { ComponentChildren } from 'preact';

// 基于 Shadow DOM 的样式隔离挂载器，防止宿主页面样式污染油猴悬浮 UI

export interface ShadowMountHandle {
  host: HTMLDivElement;
  shadow: ShadowRoot;
  mountRoot: HTMLDivElement;
  update: (vnode: ComponentChildren) => void;
  unmount: () => void;
}

export function createShadowPreactMount(
  uiAttr: string,
  cssText: string,
  parent: HTMLElement | null = document.documentElement,
): ShadowMountHandle {
  const host = document.createElement('div');
  host.setAttribute(uiAttr, 'shadow-host');
  host.style.all = 'initial';

  const shadow = host.attachShadow({ mode: 'open' });
  const styleEl = document.createElement('style');
  styleEl.textContent = cssText;
  shadow.appendChild(styleEl);

  const mountRoot = document.createElement('div');
  shadow.appendChild(mountRoot);

  if (parent) {
    parent.appendChild(host);
  }

  return {
    host,
    shadow,
    mountRoot,
    update(vnode: ComponentChildren) {
      render(vnode, mountRoot);
    },
    unmount() {
      render(null, mountRoot);
      host.remove();
    },
  };
}
