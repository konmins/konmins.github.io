/**
 * 「项目」页的数据源。
 * 这里是我自己写过的工具和开源项目——包括 Android 的，也包括跑在桌面端、命令行、浏览器里的。
 * 增删条目只改这个文件即可。
 *
 * links 字段只在仓库真的公开、能点进去看代码时才填。
 * 还没开源的项目用 note 字段标明，不要留空链接骗人。
 */

export type ProjectStatus = '活跃开发' | '维护中' | '已完成' | '暂停';

export interface Project {
	/** 项目名 */
	name: string;
	/** 平台，用于筛选按钮和角标 */
	platform: 'Android' | '桌面端' | '命令行' | 'Web' | '浏览器扩展' | '其他';
	/** 一句话说明，列表卡片上显示 */
	summary: string;
	/** 详细介绍，可省略 */
	description?: string;
	/** 技术栈标签 */
	stack: string[];
	/** 年份 */
	year: string;
	status: ProjectStatus;
	/** 是否置顶展示 */
	featured?: boolean;
	/** 补充说明，比如「暂未开源」 */
	note?: string;
	/** 相关链接 */
	links?: { label: string; url: string }[];
}

export const PROJECTS: Project[] = [
	{
		name: 'Delfin',
		platform: '桌面端',
		summary: 'DeepSeek Harness 的 Windows 托盘控制器：状态一眼可见，启停一键，带版本管理和多通道更新。',
		description:
			'dsh 自带 Web 控制台，但得一直挂着一个终端窗口。Delfin 把它收进系统托盘：右下角绿点表示运行中、红点表示已停止，右键就能启停重启，还能切 latest / next / alpha 三个更新通道。pystray + PyInstaller 打包成单文件 exe，MIT 协议。',
		stack: ['Python', 'pystray', 'PyInstaller', 'Windows'],
		year: '2026',
		status: '维护中',
		featured: true,
		links: [
			{ label: 'GitHub', url: 'https://github.com/konmins/delfin' },
			{ label: 'Releases', url: 'https://github.com/konmins/delfin/releases' },
		],
	},
	{
		name: 'MQTT 大白话 Demo',
		platform: 'Android',
		summary: 'MQTT 系列的配套 Android 工程：连接、订阅、发布、QoS、Retained、Will 都能在界面上点出来看结果。',
		description:
			'Compose 单页 + Paho 封装，3 秒固定重连、重连自动重订阅，订阅和发布都能选 QoS 0/1/2，连接时设置 Will 离线消息。Broker 地址可以在界面上改并本地持久化，默认连公共测试 Broker，拿到就能跑。',
		stack: ['Kotlin', 'Jetpack Compose', 'Paho', 'Coroutines'],
		year: '2026',
		status: '维护中',
		featured: true,
		links: [{ label: 'GitHub', url: 'https://github.com/konmins/mqtt-demo' }],
	},
	{
		name: '这个博客',
		platform: 'Web',
		summary: '用 Astro 搭的静态博客，部署在 GitHub Pages，写文章只需要提交一个 Markdown。',
		description:
			'整站客户端 JS 只有几 KB：目录高亮、主题切换、全文搜索。深色模式跟随系统不闪，产物是纯静态 HTML，扔到哪都能跑。',
		stack: ['Astro', 'TypeScript', 'GitHub Actions'],
		year: '2026',
		status: '维护中',
		featured: true,
		links: [{ label: '源码', url: 'https://github.com/konmins/konmins.github.io' }],
	},
	{
		name: 'adb-toolkit',
		platform: '命令行',
		summary: '把日常最常用的 adb 命令包成一套快捷命令，Kotlin + Clikt，native-image 打成单文件二进制。',
		description:
			'最常用的是 `adt crash -p com.example.app`，直接把最近一次崩溃的堆栈拉出来并高亮关键帧，省掉一堆 grep 和管道。写这个的起因就是 adb 无线调试那篇——命令本身不长，但每天敲几十次就很烦。',
		stack: ['Kotlin', 'Clikt', 'GraalVM'],
		year: '2025',
		status: '维护中',
		note: '暂未开源',
	},
	{
		name: '图片资源批处理工具',
		platform: '桌面端',
		summary: '把设计给的图批量转 WebP / AVIF，并生成 Android 多密度目录。Rust 写的，能直接双击运行。',
		description:
			'选 Rust 是因为要基于 image 生态做高质量编码，还要一个能直接双击的二进制。处理 200 张图比原来的 Python 脚本快一个数量级。代价是借用检查器那两周基本没写出什么来。',
		stack: ['Rust', 'image-rs'],
		year: '2024',
		status: '维护中',
		note: '暂未开源',
	},
	{
		name: 'JSON → Kotlin',
		platform: 'Web',
		summary: '粘贴 JSON 直接生成带 @Serializable 注解的 Kotlin 数据类，支持嵌套与可空推断。',
		description:
			'纯前端，数据不出浏览器。支持 kotlinx.serialization / Moshi / Gson 三种风格。选 TypeScript 的理由很直接：产物就是浏览器本身，不需要安装、不需要更新，发个链接就能用。',
		stack: ['TypeScript', 'WebAssembly'],
		year: '2024',
		status: '已完成',
		note: '暂未开源',
	},
	{
		name: 'Compose 静态检查规则',
		platform: 'Android',
		summary: '一套针对 Compose 的 Detekt 规则，在 CI 阶段拦住常见的重组与状态误用。',
		description:
			'比如「在 Composable 里直接 new 对象导致每次重组都重新分配」「把 Modifier 作为参数传递时没有使用默认值」。这类问题靠 code review 很难全抓，写成规则交给 CI 更省事。',
		stack: ['Kotlin', 'Detekt', 'PSI'],
		year: '2023',
		status: '维护中',
		note: '暂未开源',
	},
];

/** 按平台聚合，供筛选按钮使用 */
export function getPlatforms(): string[] {
	return [...new Set(PROJECTS.map((p) => p.platform))].sort((a, b) => a.localeCompare(b, 'zh'));
}
