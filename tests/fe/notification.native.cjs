// 仅由 library.native.cjs 在隔离库调用。只激活系统横幅中带本次随机标题的通知。
const assert=require('node:assert/strict');
const {randomUUID}=require('node:crypto');
const {execFileSync}=require('node:child_process');

module.exports=async function verifyToast({desktop,db}){
  const marker='WePulse test '+randomUUID().slice(0,12);
  const status=()=>desktop.evaluate(()=>window.__TAURI_INTERNALS__.invoke('notify_status'));
  const before=await status();
  assert.equal(before.enabled,true);
  assert.notEqual(before.systemAllowed,false,'Windows 已关闭此应用的通知');
  const python=source=>execFileSync('python',['-B','-X','utf8','-c',source,db,marker],{encoding:'utf8',windowsHide:true});
  python(`import sqlite3,sys
db=sqlite3.connect(sys.argv[1])
assert db.execute("SELECT count(*) FROM todo").fetchone()==(1,)
assert db.execute("UPDATE todo SET title=?,postpone_until_utc='2020-01-01T00:00:00Z' WHERE origin='manual' AND group_id IS NULL",(sys.argv[2],)).rowcount==1
db.commit()`);
  try{
    execFileSync('powershell.exe',['-NoProfile','-Command',`
      Add-Type -AssemblyName UIAutomationClient,UIAutomationTypes
      # Windows 10 的通知浮层可能不在 UIA 桌面根的子元素中。
      Add-Type -TypeDefinition @'
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
public static class ToastWindows {
  private delegate bool Visit(IntPtr h, IntPtr data);
  [DllImport("user32.dll")] private static extern bool EnumWindows(Visit visit, IntPtr data);
  [DllImport("user32.dll")] private static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll")] private static extern uint GetWindowThreadProcessId(IntPtr h, out uint owner);
  public static List<IntPtr> Visible(uint pid) {
    var result = new List<IntPtr>();
    EnumWindows(delegate(IntPtr h, IntPtr data) {
      uint owner;
      GetWindowThreadProcessId(h, out owner);
      if (owner == pid && IsWindowVisible(h)) result.Add(h);
      return true;
    }, IntPtr.Zero);
    return result;
  }
}
'@
      $tree=[System.Windows.Automation.TreeScope]
      $seen=0
      $found=0
      $all=[System.Windows.Automation.Condition]::TrueCondition
      $end=(Get-Date).AddSeconds(28)
      do {
        foreach($shell in Get-Process -Name ShellExperienceHost -ErrorAction SilentlyContinue){
          foreach($handle in [ToastWindows]::Visible($shell.Id)){
            $seen++
            $window=[System.Windows.Automation.AutomationElement]::FromHandle($handle)
            if(!$window -or $window.Current.ProcessId -ne $shell.Id){continue}
            $label=$window.FindAll($tree::Subtree,$all) | Where-Object {
              $_.Current.Name.Contains($env:WEPULSE_NOTICE_MARKER)
            } | Select-Object -Last 1
            if(!$label){continue}
            $found++
            if($label.Current.IsOffscreen){continue}
            $target=$label
            for($i=0;$i -lt 8 -and $target -and $target.Current.ProcessId -eq $shell.Id;$i++){
              $pattern=$null
              if(!$target.Current.IsOffscreen -and $target.Current.Name.Contains($env:WEPULSE_NOTICE_MARKER) -and $target.TryGetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern,[ref]$pattern)){
                $pattern.Invoke()
                exit 0
              }
              $target=[System.Windows.Automation.TreeWalker]::ControlViewWalker.GetParent($target)
            }
            throw 'Test toast does not expose InvokePattern'
          }
        }
        Start-Sleep -Milliseconds 180
      }while((Get-Date) -lt $end)
      throw "No visible test toast. Visible shell samples: $seen, matching samples: $found"
    `],{windowsHide:true,timeout:45000,env:{...process.env,WEPULSE_NOTICE_MARKER:marker}});
    await desktop.locator('.wp-detail-title').filter({hasText:marker}).waitFor();
    assert.equal(await desktop.evaluate(()=>window.__TAURI_INTERNALS__.invoke('plugin:window|is_visible')),true);
    console.log('PASS native Windows toast → matching manual task detail');
  }finally{
    const count=python(`import sys,sqlite3
db=sqlite3.connect(sys.argv[1])
print(db.execute("SELECT count(*) FROM notify_log n JOIN todo t ON t.id=n.todo_id WHERE t.title=?",(sys.argv[2],)).fetchone()[0])`).trim();
    console.log('Native notice check',{submitted:count,...await status()});
    assert.equal(count,'1');
  }
};
