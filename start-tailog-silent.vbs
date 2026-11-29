Option Explicit
Dim shell, fso, dir, psCmd, i, http
Set shell = CreateObject("WScript.Shell")
Set fso = CreateObject("Scripting.FileSystemObject")
dir = fso.GetParentFolderName(WScript.ScriptFullName)

Function IsPort3000Open()
  On Error Resume Next
  Set http = CreateObject("MSXML2.ServerXMLHTTP.6.0")
  http.setTimeouts 500, 500, 500, 500
  http.Open "GET", "http://127.0.0.1:3000/api/config", False
  http.Send
  If Err.Number = 0 And http.Status >= 200 And http.Status < 500 Then
    IsPort3000Open = True
  Else
    IsPort3000Open = False
  End If
  Err.Clear
End Function

' If first-time dependencies or frontend dist are missing, run visible setup script
If (Not fso.FolderExists(dir & "\node_modules")) Or (Not fso.FileExists(dir & "\dist\index.html")) Then
  shell.CurrentDirectory = dir
  shell.Run """" & dir & "\start-windows.bat""", 1, False
  WScript.Quit 0
End If

If Not IsPort3000Open() Then
  shell.CurrentDirectory = dir
  psCmd = "cmd /c ""set NODE_ENV=production&& npx --no-install tsx server.ts"""
  shell.Run psCmd, 0, False
  For i = 1 To 40
    WScript.Sleep 500
    If IsPort3000Open() Then Exit For
  Next
End If

shell.Run "http://localhost:3000", 1, False
