Option Explicit
Dim shell, fso, dir, desktopPath, shortcutPath, shortcut
Set shell = CreateObject("WScript.Shell")
Set fso = CreateObject("Scripting.FileSystemObject")

dir = fso.GetParentFolderName(WScript.ScriptFullName)
desktopPath = shell.SpecialFolders("Desktop")
shortcutPath = desktopPath & "\Tailog 航拍归档.lnk"

Set shortcut = shell.CreateShortcut(shortcutPath)
shortcut.TargetPath = "powershell.exe"
shortcut.Arguments = "-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File """ & dir & "\start-tailog.ps1"""
shortcut.WorkingDirectory = dir
shortcut.Description = "启动 Tailog 航拍飞机注册号识别与归档图库 (http://localhost:3000)"
shortcut.IconLocation = "shell32.dll,14"
shortcut.WindowStyle = 7
shortcut.Save

MsgBox "已在桌面创建快捷方式「Tailog 航拍归档」！" & vbCrLf & vbCrLf & _
       "以后直接双击桌面图标即可独立启动并打开 http://localhost:3000，无需依赖任何其他软件。", _
       vbInformation, "Tailog 独立启动快捷方式"
