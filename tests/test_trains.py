"""Trains: turning the all-India timetable into small files for the map."""
from collector.trains import make_squares, minutes, read_trains, tidy, write_files

SUNDAY = 64


def tables(**changes):
    def call(number, order, stop, arrive, leave):
        return {"trip_id": number, "stop_sequence": order, "stop_id": stop, "arrival_time": arrive, "departure_time": leave}
    week = {day: "0" for day in ("monday", "tuesday", "wednesday", "thursday", "friday", "saturday")}
    return {
        "stops": [{"stop_id": "A", "stop_name": "FAR  AWAY", "stop_lon": "77.0", "stop_lat": "13.0"},
                  {"stop_id": "P1", "stop_name": "PUNE JN", "stop_lon": "73.87", "stop_lat": "18.53"},
                  {"stop_id": "P2", "stop_name": "SHIVAJI NAGAR", "stop_lon": "73.85", "stop_lat": "18.53"},
                  {"stop_id": "B", "stop_name": "MUMBAI", "stop_lon": "72.83", "stop_lat": "18.94"}],
        "routes": [{"route_id": "11", "route_short_name": "11301", "route_long_name": "UDYAN  EXP"},
                   {"route_id": "00", "route_short_name": "00111", "route_long_name": "RAPID CARGO"}],
        "calendar": [{"service_id": "s", **week, "sunday": "1", "start_date": "20260101", "end_date": "20270830"}],
        "trips": [{"route_id": "11", "service_id": "s", "trip_id": "t1"}, {"route_id": "00", "service_id": "s", "trip_id": "t2"}],
        "stop_times": [call("t1", "10", "B", "33:00:00", "33:00:00"), call("t1", "1", "A", "20:00:00", "20:00:00"),
                       call("t1", "2", "P1", "28:55:00", "29:05:00"), call("t1", "3", "P2", "29:10:00", "29:12:00"),
                       call("t2", "1", "A", "01:00:00", "01:00:00"), call("t2", "2", "P1", "09:00:00", "09:00:00")],
        **changes}


def test_small_helpers():
    assert minutes("26:55:00") == 1615
    assert tidy("AMB  ANDAURA") == "Amb Andaura"


def test_a_square_holds_its_own_stations_and_their_trains():
    stations, trains = read_trains(tables(), "20261230")
    assert list(trains) == ["11301"]  # no freight
    squares = make_squares(stations, trains)
    assert sorted(squares) == ["13_77", "18_72", "18_73"]
    pune = squares["18_73"]
    assert sorted(pune["stations"]) == ["P1", "P2"]
    assert pune["trains"]["11301"] == ["UDYAN EXP", "Far Away", "Mumbai", SUNDAY, 20260101, 20270830, 4]
    assert pune["calls"]["P1"] == [["11301", 1735, 1745]]
    assert squares["13_77"]["calls"]["A"] == [["11301", None, 1200]]  # it starts here, so it never arrives


def test_trains_that_no_longer_run_are_left_out():
    assert read_trains(tables(), "20280101")[1] == {}


def test_the_files_can_be_read_one_train_at_a_time(tmp_path):
    from collector.storage import read_json
    stations, trains = read_trains(tables(), "20261230")
    write_files(tmp_path / "trains", stations, trains)
    group = read_json(tmp_path / "trains" / "runs" / "11.json", None)
    assert group["trains"]["11301"][3][0] == ["A", 1200, 1200]
    assert group["stations"]["A"] == ["Far Away", 77.0, 13.0]
    assert read_json(tmp_path / "trains" / "squares.json", None) == ["13_77", "18_72", "18_73"]
    assert read_json(tmp_path / "trains" / "squares" / "18_73.json", None)["stations"]["P1"][0] == "Pune Jn"
