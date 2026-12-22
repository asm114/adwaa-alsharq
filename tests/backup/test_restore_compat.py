import sys
import unittest
from pathlib import Path
sys.path.insert(0,str(Path(__file__).resolve().parents[2]/'tools/backup'))
from restore_compat import normalize_pre_data

HEADER=b'-- Name: messages_2026_12_14; Type: TABLE; Schema: realtime; Owner: postgres\n'
OPTION=b'ALTER TABLE ONLY realtime.messages_2026_12_14 ALTER COLUMN topic SET (pg_attver=68182627600);'

class CompatibilityTests(unittest.TestCase):
    def test_target(self):
        sql=HEADER+OPTION+b'\n'+OPTION.replace(b'68182627600',b"'123'")+b'\n'
        self.assertEqual(normalize_pre_data(sql),(HEADER+b'\n\n',2))

    def test_unrelated(self):
        for case in [OPTION,HEADER.replace(b'realtime',b'public')+OPTION,
                     HEADER+OPTION.replace(b'_14',b'_13'),
                     HEADER+OPTION.replace(b'00)',b'00, n_distinct=1)'),
                     HEADER+OPTION.replace(b'68182627600',b'bad'),
                     HEADER+b'-- Name: f; Type: FUNCTION; Schema: public; Owner: postgres\n'+OPTION]:
            self.assertEqual(normalize_pre_data(case),(case,0))
