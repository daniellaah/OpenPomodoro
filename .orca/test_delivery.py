"""Exercise real fast-forwards, detached builds and isolated vault writes."""
import json
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

import delivery as d
from delivery import permitted


class DeliveryTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        top = Path(tmp.name).resolve()
        self.root, self.source = top/"primary", top/"source"
        self.vault, self.store = top/"test vault", top/"host"
        self.vault.mkdir()
        self.store.mkdir()
        self.plugin = "test-plugin"
        self.git(top,"init","-q","-b","main",str(self.source))
        self.git(self.source,"config","user.name","Fixture")
        self.git(self.source,"config","user.email","fixture@example.invalid")
        (self.source/"manifest.json").write_text(json.dumps({"id":self.plugin}))
        (self.source/"main.js").write_text("console.log(1)")
        (self.source/"package.json").write_text(json.dumps({"name":"fixture","version":"1.0.0","scripts":{
            "build":"node --check main.js","deploy":"node deploy.cjs"}}))
        (self.source/"deploy.cjs").write_text("const fs=require('fs'),p=require('path'); fs.copyFileSync('main.js',p.join(process.argv[2],'main.js'));")
        d.output(self.source,"npm","install","--package-lock-only","--offline","--no-audit")
        self.commit()
        self.git(top,"clone","-q",str(self.source),str(self.root))
        origin="https://github.com/fixture/test"
        self.git(self.root,"remote","set-url","origin",origin)
        # Only redirect remote fetch. The rest of Git and npm run against real files.
        real_run = d.run
        def fixture_run(root,*args,**kwargs):
            if args[:3]==("git","fetch","origin"):
                args=(*args[:2],str(self.source),*args[3:])
            return real_run(root,*args,**kwargs)
        self.start(patch.object(d,"run",side_effect=fixture_run))
        (self.store/"delivery-project.json").write_text(json.dumps(dict(repository="fixture/test",base="main",
            plugin_id=self.plugin,checkout=str(self.root),node=int(d.output(top,"node","-p","process.versions.node.split('.')[0]")))))
        self.target=self.start(patch.object(d,"vault_target",return_value=(self.vault,"fixture","")))
        self.window=self.start(patch.object(d,"permitted",return_value=True))
        self.reload=self.start(patch.object(d,"reload_plugin"))
        self.pr=self.start(patch.object(d,"merged_pr"))
        self.change("main.js","console.log(2)")

    def start(self,p):
        self.addCleanup(p.stop)
        return p.start()

    def git(self,root,*args):
        return d.output(root,"git",*args)

    def commit(self):
        self.git(self.source,"add",".")
        self.git(self.source,"commit","-qm","fixture")
        return self.git(self.source,"rev-parse","HEAD")

    def change(self,name,content):
        (self.source/name).write_text(content)
        sha=self.commit()
        self.pr.return_value=(sha,d.affects_plugin(name))
        return sha

    def deliver(self,grant=None):
        return d.deliver(self.store,self.root,3,grant)

    def test_docs_only_sync(self):
        sha=self.change("README.md","Updated")
        self.assertIn("无需部署",self.deliver("test grant")["deployment"])
        self.assertEqual(self.git(self.root,"rev-parse","HEAD"),sha)
        self.target.assert_not_called()

    def test_ci_workflow_only_syncs_without_deployment_authorization(self):
        workflow = ".github/workflows/check.yml"
        (self.source/workflow).parent.mkdir(parents=True)
        sha = self.change(workflow, "name: Check plugin\n")
        receipt = self.deliver()
        self.assertEqual(self.git(self.root, "rev-parse", "HEAD"), sha)
        self.assertIn("已同步", receipt["sync"])
        self.assertIn("无需部署", receipt["deployment"])
        self.target.assert_not_called()

    def test_requires_authorization_and_window(self):
        self.assertIn("等待本项部署授权",self.deliver()["deployment"])
        self.target.assert_not_called()
        self.window.return_value=False
        self.assertIn("等待夜间",self.deliver("test grant")["deployment"])
        self.assertEqual(list(self.vault.iterdir()),[])

    def test_dirty_checkout_retry_and_idempotence(self):
        (self.root/"main.js").write_text("local edit")
        self.reload.side_effect=ValueError("reload pending")
        with self.assertRaisesRegex(ValueError,"reload pending"):
            self.deliver("test grant")
        self.assertEqual((self.vault/"main.js").read_text(),"console.log(2)")
        self.assertEqual((self.root/"main.js").read_text(),"local edit")
        self.reload.side_effect=None
        with patch.object(d,"build_deploy",side_effect=AssertionError("second deploy")):
            self.assertIn("暂缓",self.deliver()["sync"])
            self.assertIn("已部署并重载",self.deliver()["deployment"])
            self.assertEqual(self.reload.call_count,2)

    def test_newer_plugin_change_prevents_old_install(self):
        (self.source/"main.js").write_text("console.log(3)")
        self.commit()
        self.assertIn("较新的插件",self.deliver("test grant")["deployment"])
        self.target.assert_not_called()

    def test_declared_bundle_preserves_user_data(self):
        target=self.vault/".obsidian"/"plugins"/self.plugin
        target.mkdir(parents=True)
        (target/"data.json").write_text("user settings")
        d.install_bundle(self.source,".",self.vault,".obsidian",self.plugin)
        self.assertEqual((target/"main.js").read_text(),"console.log(2)")
        self.assertEqual((target/"data.json").read_text(),"user settings")
        with self.assertRaises(ValueError):
            d.install_bundle(self.source,"..",self.vault,".obsidian",self.plugin)

    def test_run_now_cannot_come_from_a_different_repository(self):
        import types
        window=types.SimpleNamespace(allowed_issues=lambda:{3})
        with patch.dict(sys.modules,{"start_window":window}):
            for repo,expected in (("someone/else",False),("fixture/test",True)):
                data=json.dumps({"closingIssuesReferences":[dict(number=3,url=f"https://github.com/{repo}/issues/3")]})
                with patch.object(d,"output",return_value=data):
                    self.assertEqual(permitted(self.root,"fixture/test",2),expected)

    def test_run_now_requires_a_verifiable_issue_url(self):
        import types
        window = types.SimpleNamespace(allowed_issues=lambda: {3})
        data = json.dumps({"closingIssuesReferences": [{"number": 3}]})
        with patch.dict(sys.modules, {"start_window": window}), patch.object(d, "output", return_value=data):
            self.assertFalse(permitted(self.root, "fixture/test", 2))
