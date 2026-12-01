"""Run one merged plugin delivery on the Orca host; print a shareable receipt."""
import argparse
import fcntl
import hashlib
import json
import os
import re
import shutil
import subprocess
import tempfile
import time
from pathlib import Path


def run(cwd, *args, optional=False, env=None):
    result = subprocess.run(args, cwd=cwd, capture_output=True, text=True, timeout=1800, env=env)
    if result.returncode and not optional:
        # Command arguments and tool output may contain a private vault path.
        raise ValueError(f"{Path(args[0]).name} 未成功（退出码 {result.returncode}）")
    return result


def output(cwd, *args, env=None):
    return run(cwd, *args, env=env).stdout.strip()


def save(path, data):
    with tempfile.NamedTemporaryFile(mode="w", dir=path.parent, delete=False) as tmp:
        json.dump(data, tmp, ensure_ascii=False)
        tmp.flush()
        os.fsync(tmp.fileno())
    os.replace(tmp.name, path)


def affects_plugin(path):
    if path.startswith(("docs/", ".github/ISSUE_TEMPLATE/", ".github/workflows/", ".orca/")):
        return False
    if path == ".github/pull_request_template.md":
        return False
    return not ("/" not in path and (path.endswith(".md") or path in {"LICENSE", ".gitignore"}))


def merged_pr(root, repo, base, number):
    api = f"repos/{repo}/pulls/{number}"
    pr = json.loads(output(root, "gh", "api", api))
    sha = pr["merge_commit_sha"] or ""
    if not (pr["merged"] and pr["base"]["ref"] == base and
            pr["base"]["repo"]["full_name"] == repo and re.fullmatch("[0-9a-f]{40}", sha)):
        raise ValueError("PR 尚未合并到指定目标分支")
    pages = json.loads(output(root, "gh", "api", "--paginate", "--slurp", api+"/files?per_page=100"))
    files = [f for page in pages for f in page]
    if len(files) != pr["changed_files"] or not files:
        raise ValueError("PR 文件清单不完整")
    return sha, any(affects_plugin(f[k]) for f in files for k in ("filename", "previous_filename") if k in f)


def ancestor(root, old, new):
    result = run(root, "git", "merge-base", "--is-ancestor", old, new, optional=True)
    if result.returncode not in (0, 1):
        raise ValueError("无法核对 Git 提交关系")
    return result.returncode == 0


def sync(root, base, tip):
    if output(root, "git", "branch", "--show-current") != base:
        return "暂缓（主工作区位于其他分支）"
    if output(root, "git", "status", "--porcelain"):
        return "暂缓（主工作区有本地改动）"
    if not ancestor(root, "HEAD", tip):
        return "暂缓（本地提交需要人工核对）"
    if output(root, "git", "rev-parse", "HEAD") != tip:
        output(root, "git", "merge", "--ff-only", tip)
    return "已同步 " + tip[:12]


def vault_target(root, plugin):
    key = plugin.replace("-", "") + ".vaultPath"
    setting = run(root, "git", "config", "--local", "--get", key, optional=True)
    if setting.returncode or not setting.stdout.strip():
        raise ValueError("本机尚未配置部署目标")
    raw = setting.stdout.strip()
    vault = Path(raw)
    if not vault.is_absolute() or not vault.is_dir():
        raise ValueError("本机部署目标未正确配置")
    vault = vault.resolve()
    registry = Path.home()/"Library/Application Support/obsidian/obsidian.json"
    matches = [k for k,v in json.loads(registry.read_text())["vaults"].items()
               if Path(v["path"]).resolve() == vault]
    if len(matches) != 1:
        raise ValueError("目标 Vault 尚未在 Obsidian 唯一登记")
    config = run(root, "git", "config", "--local", "--get", "orca.vaultConfigDir", optional=True)
    if config.returncode not in (0, 1):
        raise ValueError("无法读取 Vault 配置目录")
    return vault, matches[0], config.stdout.strip()


def build_deploy(root, cfg, sha, vault, config):
    with tempfile.TemporaryDirectory() as directory:
        tree = Path(directory).resolve()/"build"
        # A separate clone leaves the primary checkout and its worktree registry untouched.
        output(root, "git", "clone", "--local", "--no-checkout", str(root), str(tree))
        output(tree, "git", "checkout", "--detach", sha)
        if json.loads((tree/"manifest.json").read_text())["id"] != cfg["plugin_id"]:
            raise ValueError("构建的插件 ID 与本机配置不一致")
        env = os.environ.copy()
        paths = [cfg[k] for k in ("node_bin_dir","npm_bin_dir") if cfg.get(k)]
        env["PATH"] = os.pathsep.join([*paths,env.get("PATH",os.defpath)])
        if output(tree, "node", "-p", "process.versions.node.split('.')[0]", env=env) != str(cfg["node"]):
            raise ValueError(f"请先选用 Node {cfg['node']}")
        output(tree, "npm", "ci", env=env)
        output(tree, "npm", "run", "build", env=env)
        scripts = json.loads((tree/"package.json").read_text()).get("scripts",{})
        if "deploy" in scripts:
            output(tree, "npm", "run", "deploy", "--", str(vault), *([config] if config else []), env=env)
        elif "bundle_dir" in cfg:
            install_bundle(tree,cfg["bundle_dir"],vault,config or ".obsidian",cfg["plugin_id"])
        else:
            raise ValueError("项目需提供 npm deploy 或在项目参数中声明 bundle_dir")


def install_bundle(tree, directory, vault, config, plugin):
    source = (tree/directory).resolve()
    if not source.is_relative_to(tree) or not re.fullmatch(r"[a-z0-9][a-z0-9-]*",plugin):
        raise ValueError("插件构建目录或插件 ID 无效")
    if config in {"",".",".."} or Path(config).name != config:
        raise ValueError("Vault 配置目录无效")
    target = vault/config/"plugins"/plugin
    if target.resolve() != target or not (vault/config).is_dir():
        raise ValueError("Vault 插件目录无效")
    files = ["manifest.json","main.js"]
    if (source/"styles.css").exists():
        files.append("styles.css")
    if any(not (source/name).is_file() or (source/name).is_symlink() for name in files):
        raise ValueError("缺少可部署的构建文件")
    if json.loads((source/"manifest.json").read_text())["id"] != plugin:
        raise ValueError("构建产物插件 ID 不匹配")
    target.mkdir(parents=True,exist_ok=True)
    for name in files:
        with tempfile.NamedTemporaryFile(dir=target,delete=False) as tmp:
            with (source/name).open("rb") as src:
                shutil.copyfileobj(src,tmp)
        os.replace(tmp.name,target/name)


def reload_plugin(root, vault, vault_id, plugin):
    target = "vault=" + vault_id
    def connected():
        probe = run(root, "obsidian", target, "vault", "info=path", optional=True)
        return probe.returncode == 0 and probe.stdout.strip() == str(vault)

    if not connected():
        if not re.fullmatch("[a-fA-F0-9]+",vault_id):
            raise ValueError("无效的本地 Vault 登记标识")
        output(root, "open", "-g", "-a", "Obsidian", "obsidian://open?vault="+vault_id)
        for _ in range(10):
            if connected():
                break
            time.sleep(1)
        else:
            raise ValueError("插件已部署，无法连接目标 Vault；恢复桌面 CLI 后重试")
    response = output(root, "obsidian", target, "plugin:reload", "id="+plugin)
    if not re.search(r"\breloaded\b", response, re.I) or plugin not in response:
        raise ValueError("插件已部署，Obsidian 尚未确认重载")
    enabled = output(root, "obsidian", target, "plugins:enabled", "filter=community", "format=json")
    try:
        plugins = json.loads(enabled)
    except ValueError:
        plugins = []
    if not isinstance(plugins,list) or not any(
        entry == plugin or (isinstance(entry,dict) and entry.get("id") == plugin) for entry in plugins
    ):
        raise ValueError("插件已部署，尚未确认重载后仍处于启用状态")


def permitted(root, repo, number):
    from start_window import allowed_issues
    issues = allowed_issues()
    if issues is None:
        return True
    if not issues:
        return False
    data = json.loads(output(root, "gh", "pr", "view", str(number), "-R", repo,
                             "--json", "closingIssuesReferences"))
    return any(i["number"] in issues and i.get("url","").casefold() == f"https://github.com/{repo}/issues/{i['number']}".casefold()
               for i in data["closingIssuesReferences"])


def deliver(store, root, number, authorization):
    cfg = json.loads((store/"delivery-project.json").read_text())
    repo, plugin, base = (cfg[k] for k in ("repository","plugin_id","base"))
    origin = output(root, "git", "remote", "get-url", "origin").removesuffix(".git")
    if origin not in {"https://github.com/"+repo, "git@github.com:"+repo}:
        raise ValueError("原始 checkout 与配置不一致")
    if str(root) != output(root, "git", "rev-parse", "--show-toplevel") or root != Path(cfg["checkout"]):
        raise ValueError("请使用已登记的主工作区")
    sha, impact = merged_pr(root, repo, base, number)
    receipt = store/f"delivery-{number}-{sha}.json"
    with (store/"delivery.lock").open("a") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        record = json.loads(receipt.read_text()) if receipt.exists() else {}
        record.update(PR=number, commit=sha)
        save(receipt, record)
        output(root, "git", "fetch", "origin", f"refs/heads/{base}:refs/remotes/origin/{base}")
        tip = output(root, "git", "rev-parse", "refs/remotes/origin/"+base)
        if not ancestor(root, sha, tip):
            raise ValueError("合并提交已不在远端目标分支")
        record["sync"] = sync(root, base, tip)
        save(receipt, record)
        if not impact:
            state = "无需部署（文档或协作配置）"
        elif not (authorization or record.get("authorization")):
            state = "等待本项部署授权"
        elif any(affects_plugin(p) for p in output(root,"git","diff","--no-renames","--name-only",sha,tip).splitlines()):
            state = "已有较新的插件变更，交项目经理核对版本"
        else:
            vault, vault_id, config = vault_target(root, plugin)
            target = hashlib.sha256((str(vault)+"\0"+config).encode()).hexdigest()
            if record.get("target") != target:
                if record.get("target"):
                    raise ValueError("部署目标已变更，须重新确认")
                record["target"] = target
            if authorization:
                record["authorization"] = authorization
            save(receipt,record)
            if record.get("loaded"):
                state = "已部署并重载"
            elif not permitted(root, repo, number):
                state = "等待夜间空闲或对应工单的限时许可"
            else:
                if not record.get("copied"):
                    record["deployment"] = "构建或部署待完成"
                    save(receipt,record)
                    build_deploy(root,cfg,sha,vault,config)
                    record["copied"] = True
                    record["deployment"] = "已部署，等待确认重载"
                    save(receipt,record)
                reload_plugin(root,vault,vault_id,plugin)
                record["loaded"] = True
                state = "已部署并重载"
        record["deployment"] = state
        save(receipt,record)
        return {k:record[k] for k in ("PR","commit","sync","deployment")}


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("checkout",type=Path)
    parser.add_argument("pr",type=int)
    parser.add_argument("--authorization",help="维护者在当前项目群针对该项部署授权的消息引用")
    args=parser.parse_args()
    try:
        print(json.dumps(deliver(Path(__file__).resolve().parent,args.checkout.resolve(),args.pr,args.authorization),
                         ensure_ascii=False))
    except (ValueError, OSError, subprocess.SubprocessError) as error:
        # OSError and subprocess exceptions can echo private paths or argv.
        parser.exit(1,(str(error) if type(error) is ValueError else "交付未完成，请在本机检查运行环境及凭据")+"\n")
