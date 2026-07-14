Option Explicit
Dim fso, wsh, dir

Set fso = CreateObject("Scripting.FileSystemObject")
Set wsh = CreateObject("WScript.Shell")
dir = fso.GetParentFolderName(WScript.ScriptFullName)
wsh.CurrentDirectory = dir

If Not fso.FolderExists(dir & "\node_modules\express") Then
    Dim ret
    ret = wsh.Run("cmd /c cd /d """ & dir & """ && npm install", 1, True)
    If ret <> 0 Then
        MsgBox "npm install failed. Please check your internet connection.", 16, "Error"
        WScript.Quit 1
    End If
End If

wsh.Run "cmd /c cd /d """ & dir & """ && node server.js", 0, False

WScript.Sleep 1500

wsh.Run "http://localhost:3000/"
