#!/bin/sh
# 升级向导：conf/resource 的 data-share 用 {{wizard_media_share}}，升级时 DSM 会用升级向导的值重新替换，
# 不提供这个键升级会失败（spksrc #5962）。所以每次升级都问一次，默认填上次选的共享文件夹；换一个就给新的也授权并加成媒体库。
# 还可以顺便重设忘记的管理员密码（postupgrade 写进数据目录的 reset-admin-password）。
# 以套件用户运行，结果写进 $SYNOPKG_TEMP_LOGFILE。
current=""
[ -r "/var/packages/tingvia/var/media-share" ] && current="$(head -n 1 /var/packages/tingvia/var/media-share | sed 's/["\\]//g')"

case "${SYNOPKG_DSM_LANGUAGE:-}" in
  chs|cht)
    title="Tingvia 媒体文件夹"
    desc="放有声书、课程、剧集的共享文件夹。Tingvia 对它只有只读权限；换成别的共享文件夹，新的也会自动授权并加成媒体库，原来的媒体库保留。"
    label="共享文件夹"
    pw_desc="忘记 Tingvia 管理员密码时在这里填新密码（至少 8 个字符），升级后生效，所有后台登录随之失效。不用重设就留空。"
    pw_label="新管理员密码"
    pw_placeholder="不能用示例里的占位密码（如 password、changeme），请换一个自己的密码"
    ;;
  *)
    title="Tingvia media folder"
    desc="The shared folder with your audiobooks, courses or shows. Tingvia has read-only access to it. If you pick a different one, it also gets access and is added as a library; existing libraries stay."
    label="Shared folder"
    pw_desc="Forgot the Tingvia admin password? Enter a new one here (at least 8 characters). It takes effect after the upgrade and signs out every admin session. Leave it empty to keep the current password."
    pw_label="New admin password"
    pw_placeholder="Placeholder passwords such as password or changeme are not allowed. Choose your own."
    ;;
esac
# 和服务端 server/src/context.ts 的 PLACEHOLDER_PASSWORDS 同一份名单（去掉首尾空白、不分大小写）。单引号里原样保留，
# 下面的 heredoc 只做变量替换、不会再处理里面的反斜杠
pw_regex='/^(?!\\s*(?:[Pp][Aa][Ss][Ss][Ww][Oo][Rr][Dd]|[Cc][Hh][Aa][Nn][Gg][Ee]-?[Mm][Ee]|[Yy][Oo][Uu][Rr]-[Pp][Aa][Ss][Ss][Ww][Oo][Rr][Dd]|换成你的密码|换成你自己的密码)\\s*$)/'

cat >"${SYNOPKG_TEMP_LOGFILE:-/dev/stdout}" <<JSON
[{
  "step_title": "$title",
  "items": [{
    "type": "combobox",
    "desc": "$desc",
    "subitems": [{
      "key": "wizard_media_share",
      "desc": "$label",
      "defaultValue": "$current",
      "mode": "remote",
      "editable": false,
      "forceSelection": true,
      "valueField": "name",
      "displayField": "name",
      "api_store": {
        "api": "SYNO.Core.Share",
        "method": "list",
        "version": 1,
        "baseParams": { "limit": -1, "offset": 0, "shareType": "local" },
        "root": "shares",
        "idProperty": "name",
        "fields": ["name"]
      },
      "validator": { "allowBlank": false }
    }]
  }, {
    "type": "password",
    "desc": "$pw_desc",
    "subitems": [{
      "key": "wizard_reset_password",
      "desc": "$pw_label",
      "validator": { "allowBlank": true, "minLength": 8, "regex": { "expr": "$pw_regex", "errorText": "$pw_placeholder" } }
    }]
  }]
}]
JSON
