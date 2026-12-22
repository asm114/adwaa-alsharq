"""Current-capture provenance and fail-closed official-service verification."""
import io,json,os,sys,unittest
from contextlib import contextmanager
from pathlib import Path
from unittest.mock import Mock,patch
sys.path.insert(0,str(Path(__file__).resolve().parents[2]/'tools/backup'))
import backup as engine
import storage_api_check as check
from storage_api_restore import ApiRestoreError

class CurrentStorageVerificationTests(unittest.TestCase):
    def capture(self):
        manifest={'format':2,'project':engine.PROJECT,'backup_id':'20261213T133646Z-'+'a'*32,
                  'files':{p:{'sha256':'f'*64,'bytes':100} for p in engine.FULL_PARTS}}
        evidence={'backup_id':manifest['backup_id'],'project':engine.PROJECT,
                  'restore_verified':True,'storage_files_verified':True,'storage_objects_verified':31}
        return manifest,evidence

    def select(self,manifest,evidence):
        store=Mock(folder='private-folder')
        store.get_object.return_value={'Body':io.BytesIO(json.dumps(evidence).encode())}
        with patch.dict(os.environ,{'BACKUP_STORAGE_API_USE_LATEST':'true'}),patch.object(engine,'committed_manifest',return_value=manifest):
            value=check.existing_capture(store,'owner')
        store.put_object.assert_not_called()
        store.get_object.assert_called_once_with(Bucket=store.folder,
            Key=engine.PREFIX+manifest['backup_id']+'/restore-ok.json')
        return value

    def test_latest_capture_requires_matching_verified_sql_and_bytes(self):
        manifest,evidence=self.capture()
        self.assertEqual(self.select(manifest,evidence),(manifest,evidence,True))

    def test_other_capture_or_failed_evidence_cannot_certify(self):
        for field,value in [('backup_id','other'),('project','other'),('restore_verified',False),
                            ('storage_files_verified',False),('storage_objects_verified',True)]:
            manifest,evidence=self.capture();evidence[field]=value
            with self.subTest(field=field),self.assertRaises(ApiRestoreError):self.select(manifest,evidence)

    def test_missing_parts_or_wrong_project_rejected(self):
        for delta in ('project','part','id'):
            manifest,evidence=self.capture()
            if delta=='project':manifest['project']='other'
            elif delta=='part':del manifest['files']['storage']
            else:manifest['backup_id']='../../other'
            with self.subTest(delta=delta),self.assertRaises(ApiRestoreError):self.select(manifest,evidence)

    def test_service_failure_or_cleanup_failure_cannot_certify(self):
        @contextmanager
        def authenticated(*args):yield io.BytesIO(),{}
        @contextmanager
        def failed_cleanup():
            yield Mock()
            raise RuntimeError('sensitive detail must not escape')
        for fail in (True,False):
            with patch('storage_api_restore.authenticated_archive',authenticated),patch('local_storage_service.service',failed_cleanup),patch('storage_api_restore.restore') as restore:
                if fail:restore.side_effect=ApiRestoreError('API_RESTORE_READBACK_MISMATCH')
                else:restore.return_value={'storage_service_restore_verified':True}
                with self.assertRaises(engine.RestoreError) as caught:engine.verify_storage_service('encrypted-only',{})
                self.assertEqual(str(caught.exception),'RESTORE_STORAGE_SERVICE_FAILED')
                self.assertNotIn('sensitive',str(caught.exception))

    def test_service_roundtrip_counts_are_reported_without_hosted_claim(self):
        @contextmanager
        def authenticated(*args):yield io.BytesIO(),{}
        @contextmanager
        def service():yield Mock()
        report={'storage_service_restore_verified':True,'objects_verified':31,'bytes_verified':100}
        with patch('storage_api_restore.authenticated_archive',authenticated),patch('local_storage_service.service',service),patch('storage_api_restore.restore',return_value=report):
            result=engine.verify_storage_service('encrypted-only',{})
        self.assertTrue(result['storage_service_restore_verified'])
        self.assertFalse(result['hosted_supabase_restore_verified'])
        self.assertEqual(result['storage_service_objects_verified'],31)
        self.assertEqual(result['storage_service_bytes_verified'],100)

if __name__=='__main__':unittest.main()
