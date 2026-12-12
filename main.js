(() => {
    "use strict";

    const PLUGIN_SLUG = "BetterNCMFix";
    const PACKAGE_SUFFIX = ".plugin";
    const STYLE_ID = "bncm-fix-window-controls";
    const state = {
        busy: false,
        lastScan: null,
        lastCleanup: null,
        lastError: "",
        removedPackages: [],
    };

    const log = (...args) => console.log(`[${PLUGIN_SLUG}]`, ...args);
    const warn = (...args) => console.warn(`[${PLUGIN_SLUG}]`, ...args);
    const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

    function slashPath(path) {
        return String(path ?? "").trim().replace(/\\/g, "/");
    }

    function normalizePackagePath(path) {
        let value = slashPath(path).replace(/\/{2,}/g, "/");
        if (/^\/plugins\//i.test(value)) value = `.${value}`;
        else if (/^plugins\//i.test(value)) value = `./${value}`;
        return value;
    }

    function isPluginPackage(path) {
        return slashPath(path).toLowerCase().endsWith(PACKAGE_SUFFIX);
    }

    function packageName(path) {
        const parts = slashPath(path).split("/");
        return parts[parts.length - 1];
    }

    function packageKey(path) {
        return isPluginPackage(path) ? `plugins/${packageName(path)}`.toLowerCase() : "";
    }

    function manifestSlug(manifest) {
        if (manifest.slug) return manifest.slug;
        return String(manifest.name ?? "unknown")
            .replace(/[^a-zA-Z0-9 ]/g, "")
            .replace(/ /g, "-");
    }

    function findEndOfCentralDirectory(view, bytes) {
        const minimum = Math.max(0, bytes.length - 65557);
        for (let offset = bytes.length - 22; offset >= minimum; offset -= 1) {
            if (view.getUint32(offset, true) === 0x06054b50) return offset;
        }
        throw new Error("不是有效的 ZIP / .plugin 文件");
    }

    /** 只读取压缩包根目录的 manifest.json，避免解压整个插件。 */
    async function readPluginManifest(path) {
        const blob = await betterncm.fs.readFile(path);
        const bytes = new Uint8Array(await blob.arrayBuffer());
        const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
        const eocd = findEndOfCentralDirectory(view, bytes);
        const entryCount = view.getUint16(eocd + 10, true);
        let central = view.getUint32(eocd + 16, true);

        for (let index = 0; index < entryCount; index += 1) {
            if (view.getUint32(central, true) !== 0x02014b50) {
                throw new Error("ZIP 中央目录损坏");
            }

            const compression = view.getUint16(central + 10, true);
            const compressedSize = view.getUint32(central + 20, true);
            const nameLength = view.getUint16(central + 28, true);
            const extraLength = view.getUint16(central + 30, true);
            const commentLength = view.getUint16(central + 32, true);
            const localOffset = view.getUint32(central + 42, true);
            const nameBytes = bytes.subarray(central + 46, central + 46 + nameLength);
            const entryName = new TextDecoder("utf-8").decode(nameBytes);

            if (entryName === "manifest.json") {
                if (view.getUint32(localOffset, true) !== 0x04034b50) {
                    throw new Error("ZIP 本地文件头损坏");
                }
                const localNameLength = view.getUint16(localOffset + 26, true);
                const localExtraLength = view.getUint16(localOffset + 28, true);
                const dataStart = localOffset + 30 + localNameLength + localExtraLength;
                const compressed = bytes.subarray(dataStart, dataStart + compressedSize);
                let manifestBytes;

                if (compression === 0) manifestBytes = compressed;
                else if (compression === 8) {
                    if (!globalThis.fflate?.inflateSync) {
                        throw new Error("fflate 未加载，无法读取压缩的 manifest.json");
                    }
                    manifestBytes = globalThis.fflate.inflateSync(compressed, { raw: true });
                } else {
                    throw new Error(`不支持的 ZIP 压缩方式：${compression}`);
                }

                return JSON.parse(new TextDecoder("utf-8").decode(manifestBytes));
            }

            central += 46 + nameLength + extraLength + commentLength;
        }

        throw new Error("安装包内缺少 manifest.json");
    }

    async function scanPackages() {
        const paths = await betterncm.fs.readDir("./plugins");
        const packages = [];
        const errors = [];

        for (const path of paths.filter(isPluginPackage)) {
            try {
                const manifest = await readPluginManifest(path);
                packages.push({
                    path: normalizePackagePath(path),
                    key: packageKey(path),
                    manifest,
                    slug: manifestSlug(manifest),
                });
            } catch (error) {
                errors.push({ path, error: String(error) });
                warn("读取安装包失败", path, error);
            }
        }

        state.lastScan = {
            time: new Date().toISOString(),
            packageCount: packages.length,
            errors,
        };
        return packages;
    }

    async function getActivePackagePaths() {
        const active = new Map();
        const plugins = globalThis.loadedPlugins ?? {};

        for (const [slug, loaded] of Object.entries(plugins)) {
            if (!loaded?.pluginPath || loaded.devMode) continue;
            try {
                const meta = await betterncm.fs.readFileText(
                    `${loaded.pluginPath}/.plugin.path.meta`,
                );
                if (meta.trim()) active.set(slug, packageKey(meta));
            } catch {
                // 开发插件或特殊插件可能没有该元数据，不影响其它插件。
            }
        }
        return active;
    }

    async function existsForVerification(path) {
        try {
            return await betterncm.fs.exists(path);
        } catch {
            // 检查失败时绝不误报删除成功。
            return true;
        }
    }

    const originalRemove = betterncm.fs.remove.bind(betterncm.fs);
    const originalWriteFile = betterncm.fs.writeFile.bind(betterncm.fs);

    async function removePackageVerified(path) {
        const normalized = normalizePackagePath(path);
        if (!(await existsForVerification(normalized))) return true;

        let lastError = null;
        for (let attempt = 0; attempt < 3; attempt += 1) {
            try {
                await originalRemove(normalized);
            } catch (error) {
                lastError = error;
            }
            if (!(await existsForVerification(normalized))) return true;

            // v2 的 HTTP 删除接口即使失败也可能返回 200；同步原生接口作为补充，
            // 并通过 exists 再次确认，而不是直接相信返回值。
            try {
                globalThis.betterncm_native?.fs?.remove(normalized);
            } catch (error) {
                lastError = error;
            }
            if (!(await existsForVerification(normalized))) return true;
            await delay(120 * (attempt + 1));
        }

        throw new Error(`安装包删除后仍然存在：${normalized}${lastError ? `；${lastError}` : ""}`);
    }

    async function findSlugByActiveMetadata(path) {
        const wanted = packageKey(path);
        const active = await getActivePackagePaths();
        for (const [slug, key] of active.entries()) {
            if (key === wanted) return slug;
        }
        return "";
    }

    async function removePackageAndSiblings(path) {
        const packages = await scanPackages();
        const wanted = packageKey(path);
        const current = packages.find((item) => item.key === wanted);
        const slug = current?.slug || await findSlugByActiveMetadata(path);
        const targets = slug
            ? packages.filter((item) => item.slug === slug)
            : [{ path: normalizePackagePath(path), key: wanted, slug: "" }];

        if (targets.length === 0) {
            targets.push({ path: normalizePackagePath(path), key: wanted, slug });
        }

        const removed = [];
        for (const target of targets) {
            await removePackageVerified(target.path);
            removed.push(target.path);
        }

        state.removedPackages.push(...removed);
        log(`已卸载 ${slug || packageName(path)}，清理安装包：`, removed);
        return { slug, removed };
    }

    async function cleanupDuplicatePackages(options = {}) {
        if (state.busy) return { skipped: true, reason: "另一个清理任务正在运行" };
        state.busy = true;
        state.lastError = "";

        try {
            const packages = await scanPackages();
            const active = await getActivePackagePaths();
            const groups = new Map();
            for (const item of packages) {
                if (!groups.has(item.slug)) groups.set(item.slug, []);
                groups.get(item.slug).push(item);
            }

            const removed = [];
            const failed = [];
            const keepKey = options.keepPath ? packageKey(options.keepPath) : "";

            for (const [slug, group] of groups.entries()) {
                if (options.slug && options.slug !== slug) continue;
                if (group.length < 2) continue;

                const keep = keepKey || active.get(slug) || "";
                if (!keep || !group.some((item) => item.key === keep)) continue;

                for (const item of group) {
                    if (item.key === keep) continue;
                    try {
                        await removePackageVerified(item.path);
                        removed.push(item.path);
                    } catch (error) {
                        failed.push({ path: item.path, error: String(error) });
                    }
                }
            }

            state.removedPackages.push(...removed);
            state.lastCleanup = {
                time: new Date().toISOString(),
                removed,
                failed,
            };
            if (removed.length) log("已清理重复安装包", removed);
            if (failed.length) warn("部分重复安装包清理失败", failed);
            return { removed, failed, skipped: false };
        } catch (error) {
            state.lastError = String(error);
            throw error;
        } finally {
            state.busy = false;
        }
    }

    function patchFileSystem() {
        if (betterncm.fs.__betterNCMFixPatched) return;

        betterncm.fs.remove = async function patchedRemove(path) {
            if (!isPluginPackage(path)) return originalRemove(path);
            await removePackageAndSiblings(path);
            return true;
        };

        betterncm.fs.writeFile = async function patchedWriteFile(path, content) {
            const result = await originalWriteFile(path, content);
            if (result && isPluginPackage(path)) {
                try {
                    const manifest = await readPluginManifest(path);
                    await cleanupDuplicatePackages({
                        slug: manifestSlug(manifest),
                        keepPath: path,
                    });
                } catch (error) {
                    state.lastError = String(error);
                    warn("新安装包已写入，但旧版本清理失败", error);
                }
            }
            return result;
        };

        Object.defineProperty(betterncm.fs, "__betterNCMFixPatched", {
            value: true,
            configurable: false,
            enumerable: false,
            writable: false,
        });
    }

    let windowRepairScheduled = false;
    function repairWindowControls() {
        windowRepairScheduled = false;
        const controls = document.querySelectorAll(
            '.m-winctrl, #page_pc_main_nav [class*="WindowOpBarContainer_"]',
        );
        for (const control of controls) {
            const v3Nav = control.closest("#page_pc_main_nav");
            if (v3Nav) {
                // 只添加标记类，通过 Grid/Flex 排版，不搬移或替换 React 节点。
                control.classList.add("bncm-fix-v3-window-controls");
                v3Nav.classList.add("bncm-fix-v3-nav");
                continue;
            }

            control.classList.add("bncm-fix-window-controls");
            const host = control.closest("header.g-hd, .g-hd, header") || control.parentElement;
            host?.classList?.add("bncm-fix-window-controls-host");
            const width = Math.ceil(control.getBoundingClientRect().width);
            if (width > 0) {
                document.documentElement.style.setProperty(
                    "--bncm-fix-controls-width",
                    `${width}px`,
                );
            }
        }
        return controls.length;
    }

    function scheduleWindowRepair() {
        if (windowRepairScheduled) return;
        windowRepairScheduled = true;
        requestAnimationFrame(repairWindowControls);
    }

    function installWindowControlsFix() {
        let style = document.getElementById(STYLE_ID);
        if (!style) {
            style = document.createElement("style");
            style.id = STYLE_ID;
            style.textContent = betterncm_native.fs.readFileText(
                `${plugin.pluginPath}/window-controls.css`,
            );
            document.head.appendChild(style);
        }

        scheduleWindowRepair();
        window.addEventListener("resize", scheduleWindowRepair, { passive: true });
        window.addEventListener("hashchange", scheduleWindowRepair, { passive: true });

        const observer = new MutationObserver(scheduleWindowRepair);
        observer.observe(document.documentElement, {
            childList: true,
            subtree: true,
            attributes: true,
            attributeFilter: ["class"],
        });
    }

    function createSettingsPanel() {
        const root = document.createElement("section");
        root.className = "bncm-fix-settings";

        const title = document.createElement("h3");
        title.textContent = "BetterNCM Fix";
        root.appendChild(title);

        const description = document.createElement("p");
        description.textContent =
            "顶栏关闭按钮修复已自动启用。卸载插件时会删除其全部历史安装包；安装更新和启动时也会自动清理重复包。";
        root.appendChild(description);

        const status = document.createElement("pre");
        const renderStatus = () => {
            status.textContent = JSON.stringify({
                busy: state.busy,
                lastScan: state.lastScan,
                lastCleanup: state.lastCleanup,
                lastError: state.lastError,
                removedPackages: state.removedPackages,
            }, null, 2);
        };
        renderStatus();
        root.appendChild(status);

        const cleanupButton = document.createElement("button");
        cleanupButton.textContent = "立即扫描并清理重复安装包";
        cleanupButton.addEventListener("click", async () => {
            cleanupButton.disabled = true;
            cleanupButton.textContent = "正在扫描…";
            try {
                await cleanupDuplicatePackages();
            } catch (error) {
                state.lastError = String(error);
            } finally {
                cleanupButton.disabled = false;
                cleanupButton.textContent = "立即扫描并清理重复安装包";
                renderStatus();
            }
        });
        root.appendChild(cleanupButton);
        return root;
    }

    globalThis.BetterNCMFix = {
        state,
        normalizePackagePath,
        packageKey,
        manifestSlug,
        readPluginManifest,
        scanPackages,
        removePackageVerified,
        removePackageAndSiblings,
        cleanupDuplicatePackages,
        repairWindowControls,
    };

    installWindowControlsFix();
    patchFileSystem();
    plugin.onConfig(createSettingsPanel);
    plugin.onAllPluginsLoaded(() => {
        cleanupDuplicatePackages().catch((error) => {
            state.lastError = String(error);
            warn("启动重复包清理失败", error);
        });
    });
})();
