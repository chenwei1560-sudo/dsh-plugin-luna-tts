# <img src="./icon.png" width="48" height="48" alt="VUI Labs"> Luna-TTS AI 配音

在 DeepSeek Harness 里挑选音色，把短视频、课程和产品演示文案做成可交付的 WAV 文件。可以按条目分别导出，也可以把长稿分段合成为一条音轨。这是社区维护的客户端插件。

## 先听声音

安装后，在新会话里试试下面的说法。

> 用 Luna-TTS 找几个适合中文播客的音色，给我试听链接。先不生成配音。

> 用 Luna-TTS 估算这份稿子的配音用量，只估算，不合成。

试听使用 [VUI Labs 公开系统音色目录](https://doc.vuilabs.cn/api-reference/system-voice/)里的预录样音。插件只请求目录，搜索词在本地筛选。可直接听[景澄](https://lunalab-res.oss-cn-hangzhou.aliyuncs.com/ttsPreV1/luna15-cn-production/20261104/jingcheng/jingcheng-01-demo-lunatts-1013-r5.wav)和[沁瑶](https://lunalab-res.oss-cn-hangzhou.aliyuncs.com/ttsPreV1/luna15-cn-production/20261104/qinyao/qinyao-demo-lunatts-1103-r1.wav)。试听和预估均无需 VUI Labs Key。Harness 模型本身的用量另计。

## 安装

在 [DeepSeek Harness](https://www.deepseek.com/zh/harness/) 的插件页添加 Git 来源 `github:chenwei1560-sudo/dsh-plugin-luna-tts#v0.1.1`。也可以用 Harness 命令行安装，桌面版需已初始化并完全退出。

```sh
dsh plugin --profile desktop add github:chenwei1560-sudo/dsh-plugin-luna-tts#v0.1.1
```

Web 版将 `desktop` 换成 `web`。安装后重启 Harness 并新建会话。也可以下载发布页的 tgz 包，将以上命令中的 Git 来源替换为安装包的绝对路径。插件是原生 JavaScript，无需构建，没有运行时 npm 依赖。

<a id="setup"></a>
## 配置个人配音

1. 在 [VUI Labs](https://vuilabs.cn/) 登录或注册，选择已开通语音合成的项目并创建 API Key。请查看[项目计费和赠送额度](https://doc.vuilabs.cn/price/)。
2. 在本机设置 `VUILABS_API_KEY`。桌面版可在当前用户目录的 `.dsh/.env` 文件中添加下面一行，把示例值替换成自己的 Key。该文件是明文的，仅允许自己读取。使用自定义 `DSH_HOME` 时在对应目录操作。也可使用 Harness 凭据库中的同名引用。不要把密钥发进对话或放入项目仓库。
3. 完全退出并重新打开 Harness，选择允许写入的本地工作区。每批合成会请求一次授权，核对条目和用量后再确认。

```dotenv
VUILABS_API_KEY=your_project_key
```

> 用 Luna-TTS 配音，每条分别保存成 WAV。第一条用景澄，0.9 倍语速，读「晚上好，欢迎收听今天的节目。」第二条用 Daisy，正常语速，读「Welcome to our show.」

| 语言 | 示例音色 | ID |
| --- | --- | --- |
| 中文 | 沁瑶、景澄 | `qinyao`、`jingcheng` |
| 英语 | Daisy | `daisy` |
| 日语 | Kanade | `kanade` |
| 韩语 | Ji-hoon | `ji-hoon` |

音色以在线目录为准。可指定已获授权的项目音色 ID。语速范围为 0.6 到 1.2 倍。

## 文件和数据

- `luna_tts_voices` 按需读取公开音色目录，不附带密钥。播放样音时播放器会访问对应的官方音频地址。
- `luna_tts_plan` 在本地估算分段和计费字符。实际用量以 VUI Labs 账单为准。
- `luna_tts` 经会话授权后把文案和配音参数提交至 [VUI Labs 同步语音合成接口](https://doc.vuilabs.cn/api-reference/text-to-speech/)。凭据仅放在发向 `https://api.vuilabs.cn/v1/text-to-speech` 的请求头中，禁止跟随重定向。插件不另设中转服务器或遥测。
- 每批支持 1 至 20 条文案，最多 32 次合成。单次上限 500 个加权字符，长文优先按句拆分并合并相同格式的 PCM WAV。文件以 `Luna-批次-序号.wav` 命名，保存在工作区根目录，不覆盖已有文件。
- 如果合成中途失败，后续请求停止，已保存的文件会保留。当前条目可保存的片段标记为 `-partial.wav`。网络超时可能已经计费，请先核对用量。主动取消可能只留下先前完成的条目。
- 只读工作区和未获批的会话不会合成。Harness 0.2 系列使用本地实际目录，0.3 系列优先使用宿主的二进制写入接口。

## 卸载与测试

```sh
dsh plugin --profile desktop remove dsh-plugin-luna-tts
```

卸载不会删除已导出的音频和个人凭据。不再使用时可单独移除 `VUILABS_API_KEY`。在源码目录使用 Node.js 22 及以上运行 `npm test`，测试使用模拟音频，不消耗项目额度。

客户端代码使用 [MIT 许可证](LICENSE)。VUI Labs 品牌标识（`icon.png`）的权利归相应权利人所有，未纳入代码的 MIT 授权。VUI Labs 的在线服务、音色和录音由相应权利人提供，不随本仓库分发。
