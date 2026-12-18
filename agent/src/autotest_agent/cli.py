"""AutoTest CLI：稳定 JSON 信封、退出码 0/1/2/3、普通模式简短中文。"""

from __future__ import annotations

import argparse
import json
import logging
import sys
from pathlib import Path
from typing import Any

from . import __version__
from .client import AutoTestClient
from .errors import AgentError, usage_error
from .ops import AutoTestOps

EXIT_OK = 0
EXIT_BACKEND_REJECTED = 1
EXIT_USAGE = 2
EXIT_UNREACHABLE = 3


class _Parser(argparse.ArgumentParser):
    def error(self, message: str) -> None:  # type: ignore[override]
        raise usage_error(message)


def _add_json_flag(parser: argparse.ArgumentParser) -> None:
    parser.add_argument("--json", dest="json_flag", action="store_true", help="输出稳定 JSON 信封")


def _build_parser() -> _Parser:
    parser = _Parser(prog="autotest", description="AutoTest 外部调用入口（CLI + MCP；不内置模型）")
    parser.add_argument("--version", action="version", version=f"autotest-agent {__version__}")
    _add_json_flag(parser)
    sub = parser.add_subparsers(dest="command", required=True)

    p_status = sub.add_parser("status", help="查看后端与设备状态")
    _add_json_flag(p_status)

    p_device = sub.add_parser("device", help="设备查询/截图/界面检查")
    device_sub = p_device.add_subparsers(dest="device_command", required=True)
    p_device_list = device_sub.add_parser("list", help="列出设备")
    p_device_list.add_argument("--refresh", action="store_true", help="强制刷新设备列表")
    _add_json_flag(p_device_list)
    p_device_shot = device_sub.add_parser("screenshot", help="保存最新截图")
    p_device_shot.add_argument("--serial", required=True)
    p_device_shot.add_argument("-o", "--output", required=True, help="输出 PNG 文件路径")
    _add_json_flag(p_device_shot)
    p_device_inspect = device_sub.add_parser("inspect", help="检查前台应用与可操作节点")
    p_device_inspect.add_argument("--serial", required=True)
    p_device_inspect.add_argument("--limit", type=int, default=None)
    _add_json_flag(p_device_inspect)

    p_mirror = sub.add_parser("mirror", help="镜像会话控制")
    mirror_sub = p_mirror.add_subparsers(dest="mirror_command", required=True)
    for name, help_text in (("start", "启动镜像"), ("status", "查询镜像状态"), ("stop", "停止镜像")):
        mp = mirror_sub.add_parser(name, help=help_text)
        mp.add_argument("--serial", required=True)
        if name == "start":
            mp.add_argument("--max-size", type=int, default=None)
            mp.add_argument("--max-fps", type=int, default=None)
            mp.add_argument("--video-bit-rate", type=int, default=None)
            mp.add_argument("--crop", default=None)
        _add_json_flag(mp)

    p_script = sub.add_parser("script", help="脚本规范/查询/校验/创建/更新")
    script_sub = p_script.add_subparsers(dest="script_command", required=True)
    p_guide = script_sub.add_parser("guide", help="查看节点规范")
    p_guide.add_argument("--type", dest="node_type", default=None)
    _add_json_flag(p_guide)
    p_slist = script_sub.add_parser("list", help="列出脚本")
    p_slist.add_argument("--limit", type=int, default=None)
    p_slist.add_argument("--offset", type=int, default=None)
    p_slist.add_argument("--query", default=None)
    _add_json_flag(p_slist)
    p_sget = script_sub.add_parser("get", help="读取脚本")
    p_sget.add_argument("script_id")
    _add_json_flag(p_sget)
    p_svalidate = script_sub.add_parser("validate", help="校验脚本（不写入）")
    p_svalidate.add_argument("--file", required=True, help="脚本 JSON 文件路径；- 表示 stdin")
    _add_json_flag(p_svalidate)
    p_screate = script_sub.add_parser("create", help="创建脚本")
    p_screate.add_argument("--file", default=None, help="脚本 JSON 文件路径；- 表示 stdin")
    p_screate.add_argument("--name", default=None)
    p_screate.add_argument("--notes", default="")
    p_screate.add_argument("--project-id", default=None)
    _add_json_flag(p_screate)
    p_supdate = script_sub.add_parser("update", help="更新脚本（必须带读取时的版本）")
    p_supdate.add_argument("script_id")
    p_supdate.add_argument("--file", required=True, help="脚本 JSON 文件路径；- 表示 stdin")
    p_supdate.add_argument("--expected-updated-at", required=True, help="读取脚本时返回的 updated_at")
    p_supdate.add_argument("--name", default=None)
    p_supdate.add_argument("--notes", default=None)
    _add_json_flag(p_supdate)

    p_run = sub.add_parser("run", help="运行启动/等待/查看/停止")
    run_sub = p_run.add_subparsers(dest="run_command", required=True)
    p_rstart = run_sub.add_parser("start", help="启动运行")
    p_rstart.add_argument("--script", dest="script_id", required=True)
    p_rstart.add_argument("--serial", required=True)
    p_rstart.add_argument("--var", action="append", default=[], metavar="KEY=VALUE")
    p_rstart.add_argument("--vars-file", default=None, help="JSON 对象文件，作为运行参数")
    p_rstart.add_argument("--wait", action="store_true", help="本地循环等待到终态（中断不停止运行）")
    _add_json_flag(p_rstart)
    p_rwait = run_sub.add_parser("wait", help="等待运行（单次最多约 25 秒）")
    p_rwait.add_argument("run_id", type=int)
    p_rwait.add_argument("--timeout-ms", type=int, default=25_000)
    _add_json_flag(p_rwait)
    p_rshow = run_sub.add_parser("show", help="查看运行详情")
    p_rshow.add_argument("run_id", type=int)
    p_rshow.add_argument("--step-limit", type=int, default=50)
    p_rshow.add_argument("--step-offset", type=int, default=0)
    _add_json_flag(p_rshow)
    p_rlist = run_sub.add_parser("list", help="列出最近运行")
    p_rlist.add_argument("--limit", type=int, default=None)
    p_rlist.add_argument("--offset", type=int, default=None)
    p_rlist.add_argument("--status", default=None)
    p_rlist.add_argument("--script-id", default=None)
    _add_json_flag(p_rlist)
    p_rstop = run_sub.add_parser("stop", help="请求停止运行")
    p_rstop.add_argument("run_id", type=int)
    p_rstop.add_argument("--wait", action="store_true", help="有界等待终态（最多约 25 秒）")
    _add_json_flag(p_rstop)

    p_mcp = sub.add_parser("mcp", help="以 stdio 启动 MCP 服务")
    _add_json_flag(p_mcp)
    return parser


def _read_json_file(path: str) -> dict[str, Any]:
    if path == "-":
        raw = sys.stdin.read()
    else:
        try:
            raw = Path(path).read_text(encoding="utf-8")
        except OSError as exc:
            raise usage_error(f"读取文件失败：{path}（{exc}）") from exc
    try:
        data = json.loads(raw)
    except json.JSONDecodeError as exc:
        raise usage_error(f"JSON 解析失败：{exc}") from exc
    if not isinstance(data, dict):
        raise usage_error("脚本 JSON 必须是对象")
    return data


def _parse_variables(var_items: list[str], vars_file: str | None) -> dict[str, str]:
    variables: dict[str, Any] = {}
    if vars_file:
        variables.update(_read_json_file(vars_file))
    for item in var_items:
        if "=" not in item:
            raise usage_error(f"--var 需要 KEY=VALUE 形式：{item}")
        key, value = item.split("=", 1)
        if not key.strip():
            raise usage_error(f"--var 的 KEY 不能为空：{item}")
        variables[key.strip()] = value
    return {str(key): str(value) for key, value in variables.items()}


def _json_ok(data: Any) -> None:
    print(json.dumps({"ok": True, "data": data}, ensure_ascii=False))


def _json_error(error: AgentError) -> None:
    print(
        json.dumps(
            {"ok": False, "error": error.to_dict()},
            ensure_ascii=False,
        )
    )


def _print_run_summary(run: dict[str, Any]) -> None:
    progress = run.get("progress") if isinstance(run.get("progress"), dict) else {}
    percent = progress.get("percent")
    percent_text = f"{percent}%" if percent is not None else "?"
    print(
        f"运行 #{run.get('id')}：{run.get('status')}（{run.get('script_name') or run.get('script_id')}，"
        f"设备 {run.get('device_serial')}，进度 {percent_text}）"
    )
    if run.get("error"):
        error = run["error"] if isinstance(run["error"], dict) else {}
        print(f"失败原因：[{error.get('code')}] {error.get('message')}")
    if run.get("summary"):
        print(f"摘要：{json.dumps(run['summary'], ensure_ascii=False)}")


def _print_run_detail(detail: dict[str, Any]) -> None:
    _print_run_summary(detail)
    print(
        f"步骤：共 {detail.get('steps_total', 0)} 条，显示 {detail.get('steps_offset', 0)}"
        f"..{detail.get('steps_offset', 0) + len(detail.get('steps') or [])}"
        + ("（还有更多）" if detail.get("steps_has_more") else "")
    )
    for step in detail.get("steps") or []:
        line = (
            f"- {step.get('step_id')} {step.get('step_name') or ''} [{step.get('status')}]"
            f" {step.get('duration_ms')}ms"
        )
        if step.get("error"):
            error = step["error"] if isinstance(step["error"], dict) else {}
            line += f" 错误=[{error.get('code')}] {error.get('message')}"
        if step.get("output_truncated"):
            line += "（输出已截断，完整内容见运行详情页）"
        print(line)
    artifacts = detail.get("artifacts") or []
    if artifacts:
        print(f"产物引用：{len(artifacts)} 个（完整内容见运行详情页）")
        for artifact in artifacts[:10]:
            print(f"- #{artifact.get('id')} {artifact.get('kind')} {artifact.get('name')} {artifact.get('url') or ''}")


def _print_guide(data: dict[str, Any]) -> None:
    if "node_type" in data:
        node = data.get("node") if isinstance(data.get("node"), dict) else {}
        print(f"{data.get('node_type')}：{node.get('summary')}")
        print("params：" + json.dumps(node.get("params"), ensure_ascii=False))
        print("example：" + json.dumps(node.get("example"), ensure_ascii=False))
        return
    print(f"AutoTest 脚本规范 v{data.get('guide_version')}（schema_version={data.get('schema_version')}）")
    print("节点类型：" + " / ".join(data.get("node_types") or []))
    print("查看单个节点：autotest script guide --type <节点类型>；完整规范请加 --json。")


def _dispatch(args: argparse.Namespace, json_mode: bool) -> Any:
    command = args.command
    if command == "mcp":
        from .mcp_server import serve_stdio

        serve_stdio()
        return None

    with AutoTestClient() as client:
        ops = AutoTestOps(client)
        if command == "status":
            data = ops.status()
            if json_mode:
                return data
            backend = data["backend"]
            devices = data["devices"]
            print(
                f"AutoTest 后端：{backend.get('url')}（状态 {backend.get('status')}，版本 {backend.get('version')}）"
            )
            if devices.get("state") == "no_devices":
                print("设备：未检测到设备")
            elif devices.get("state") == "devices_unavailable":
                print(f"设备：共 {devices.get('total')} 台，但在线 0 台（设备不可用）")
            else:
                print(
                    f"设备：{devices.get('online')} 在线 / {devices.get('total')} 台，"
                    f"占用 {devices.get('busy')} 台"
                )
            return None

        if command == "device":
            sub = args.device_command
            if sub == "list":
                data = ops.device_list(refresh=bool(args.refresh))
                if json_mode:
                    return data
                if not data["items"]:
                    print("未检测到设备")
                for item in data["items"]:
                    status = "在线" if item["state"] == "device" else item["state"]
                    busy = f"占用：{item['busy_reason'] or '是'}" if item["busy"] else "空闲"
                    print(f"{item['serial']}  {status}  {item.get('model') or '-'}  {busy}")
                return None
            if sub == "screenshot":
                data_bytes = ops.screen_capture(args.serial)
                output_path = Path(args.output)
                try:
                    output_path.parent.mkdir(parents=True, exist_ok=True)
                    output_path.write_bytes(data_bytes)
                except OSError as exc:
                    raise usage_error(f"写入截图失败：{args.output}（{exc}）") from exc
                payload = {"serial": args.serial, "path": str(output_path), "bytes": len(data_bytes)}
                if json_mode:
                    return payload
                print(f"已保存截图：{output_path}（{len(data_bytes)} 字节）")
                return None
            if sub == "inspect":
                data = ops.ui_inspect(args.serial, limit=args.limit)
                if json_mode:
                    return data
                foreground = data.get("foreground") or {}
                print(
                    f"前台应用：{foreground.get('package') or '未知'}"
                    + (f" / {foreground.get('activity')}" if foreground.get("activity") else "")
                )
                print(
                    f"可操作节点：返回 {data.get('returned')} 个（总节点 {data.get('node_count')}）"
                    + ("，结果已截断" if data.get("truncated") else "")
                )
                for node in data.get("nodes") or []:
                    label = node.get("text") or node.get("content_desc") or node.get("resource_id") or "-"
                    print(f"- [{node.get('center')}] {label}  bounds={node.get('bounds')}")
                return None

        if command == "mirror":
            sub = args.mirror_command
            if sub == "start":
                data = ops.mirror_start(
                    args.serial,
                    max_size=args.max_size,
                    max_fps=args.max_fps,
                    video_bit_rate=args.video_bit_rate,
                    crop=args.crop,
                )
            elif sub == "status":
                data = ops.mirror_status(args.serial)
            else:
                data = ops.mirror_stop(args.serial)
            if json_mode:
                return data
            state = "运行中" if data.get("active") else "未运行"
            prefix = "已运行，无需重复启动；" if data.get("already_running") else ""
            print(f"镜像 {args.serial}：{state}（{prefix}控制台：{data.get('console_url')}）")
            return None

        if command == "script":
            sub = args.script_command
            if sub == "guide":
                data = ops.script_guide(args.node_type)
                if json_mode:
                    return data
                _print_guide(data)
                return None
            if sub == "list":
                data = ops.script_list(limit=args.limit, offset=args.offset, query=args.query)
                if json_mode:
                    return data
                print(f"脚本：共 {data['total']} 个，显示 {len(data['items'])} 个")
                for item in data["items"]:
                    print(
                        f"- {item['id']}  {item['name']}  （{item.get('step_count', 0)} 步，"
                        f"更新 {item.get('updated_at') or '-'}）"
                    )
                return None
            if sub == "get":
                data = ops.script_get(args.script_id)
                if json_mode:
                    return data
                print(
                    f"脚本 {data.get('id')}：{data.get('name')}（updated_at={data.get('updated_at')}）"
                )
                print(json.dumps(data.get("data"), ensure_ascii=False, indent=2))
                return None
            if sub == "validate":
                data = ops.script_validate(_read_json_file(args.file))
                if json_mode:
                    return data
                if data["valid"]:
                    print("校验通过")
                else:
                    print("校验未通过：")
                for warning in data.get("warnings") or []:
                    print(f"警告 [{warning.get('code')}] {warning.get('message')}")
                for error in data.get("errors") or []:
                    print(f"错误 [{error.get('code')}] {error.get('path')}: {error.get('message')}")
                return None
            if sub == "create":
                file_data = _read_json_file(args.file) if args.file else None
                name = args.name or (file_data.get("name") if isinstance(file_data, dict) else None)
                if not name:
                    raise usage_error("script create 需要 --name，或 --file 中的 data.name")
                data = ops.script_create(
                    str(name),
                    file_data,
                    notes=args.notes,
                    project_id=args.project_id,
                )
                if json_mode:
                    return data
                print(f"已创建脚本：{data.get('id')}（updated_at={data.get('updated_at')}）")
                return None
            if sub == "update":
                file_data = _read_json_file(args.file)
                data = ops.script_update(
                    args.script_id,
                    args.expected_updated_at,
                    data=file_data,
                    name=args.name,
                    notes=args.notes,
                )
                if json_mode:
                    return data
                print(f"已更新脚本：{data.get('id')}（updated_at={data.get('updated_at')}）")
                return None

        if command == "run":
            sub = args.run_command
            if sub == "start":
                variables = _parse_variables(args.var, args.vars_file)
                data = ops.run_start(args.script_id, args.serial, variables)
                if args.wait:
                    run_id = data.get("run_id")
                    if run_id is None:
                        raise AgentError("INTERNAL", "后端未返回 run_id", {"run": data}, exit_code=1)
                    while True:
                        waited = ops.run_wait(int(run_id), timeout_ms=25_000)
                        data = waited
                        if not waited.get("still_running"):
                            break
                if json_mode:
                    return data
                _print_run_summary(data)
                return None
            if sub == "wait":
                data = ops.run_wait(args.run_id, timeout_ms=args.timeout_ms)
                if json_mode:
                    return data
                _print_run_summary(data)
                if data.get("still_running"):
                    print("仍在运行中；可稍后再次查询。")
                return None
            if sub == "show":
                data = ops.run_get(
                    args.run_id,
                    step_limit=args.step_limit,
                    step_offset=args.step_offset,
                )
                if json_mode:
                    return data
                _print_run_detail(data)
                return None
            if sub == "list":
                data = ops.run_list(
                    limit=args.limit,
                    offset=args.offset,
                    status=args.status,
                    script_id=args.script_id,
                )
                if json_mode:
                    return data
                print(f"运行记录：共 {data['total']} 条，显示 {len(data['items'])} 条")
                for item in data["items"]:
                    progress = item.get("progress") if isinstance(item.get("progress"), dict) else {}
                    print(
                        f"- #{item.get('id')}  {item.get('status')}  {item.get('script_name') or item.get('script_id')}"
                        f"  {item.get('device_serial')}  进度 {progress.get('percent')}%"
                    )
                return None
            if sub == "stop":
                data = ops.run_stop(args.run_id, wait=bool(args.wait))
                if json_mode:
                    return data
                _print_run_summary(data)
                if data.get("still_running"):
                    print("停止请求已发送，运行仍在收尾；可稍后查询。")
                return None

    raise usage_error(f"未知命令：{command}")


def main(argv: list[str] | None = None) -> int:
    logging.basicConfig(stream=sys.stderr, level=logging.WARNING, format="%(levelname)s %(message)s")
    args_list = list(sys.argv[1:] if argv is None else argv)
    json_mode = "--json" in args_list
    parser = _build_parser()
    try:
        args = parser.parse_args(args_list)
        result = _dispatch(args, json_mode)
    except AgentError as exc:
        if json_mode:
            _json_error(exc)
        else:
            print(f"错误[{exc.code}]：{exc.message}", file=sys.stderr)
            if exc.details:
                print(f"详情：{json.dumps(exc.details, ensure_ascii=False)}", file=sys.stderr)
        return exc.exit_code
    except KeyboardInterrupt:
        print("已中断本地等待；设备上的运行不会被停止。", file=sys.stderr)
        return 130
    except BrokenPipeError:
        return 1
    if args.command == "mcp":
        return EXIT_OK
    if json_mode:
        _json_ok(result)
    return EXIT_OK
