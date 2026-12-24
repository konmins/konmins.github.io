/**
 * 关于页「GitHub 上的东西」的数据源。
 *
 * 只放真正公开、能点进去看代码的仓库。
 * 没开源的项目写在 src/data/projects.ts 里，卡片上会标「未开源」。
 */

export interface Repo {
	/** 仓库名（跟 GitHub 上的一致） */
	name: string;
	/** 仓库地址 */
	url: string;
	/** 一句话说明 */
	desc: string;
	/** 主要语言 */
	lang: string;
}

export const REPOS: Repo[] = [
	{
		name: 'Delfin',
		url: 'https://github.com/konmins/delfin',
		desc: 'DeepSeek Harness 的 Windows 托盘控制器。状态一眼可见，启停重启一键完成，带版本管理和多通道更新。',
		lang: 'Python',
	},
	{
		name: 'mqtt-demo',
		url: 'https://github.com/konmins/mqtt-demo',
		desc: 'MQTT 系列的 Android 示例工程。连接、订阅、发布、QoS、Retained、Will 在界面上都能点出来看结果。',
		lang: 'Kotlin',
	},
	{
		name: 'konmins.github.io',
		url: 'https://github.com/konmins/konmins.github.io',
		desc: '这个博客的源码。Astro + TypeScript，写完一篇 Markdown 推上去就发布。',
		lang: 'TypeScript',
	},
];
