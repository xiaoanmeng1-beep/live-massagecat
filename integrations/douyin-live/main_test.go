package main

import (
	"bufio"
	"bytes"
	"encoding/json"
	"strings"
	"testing"

	live "github.com/jwwsjlm/douyinLive/v2"
	d "github.com/jwwsjlm/douyinlive-proto/generated/new_douyin"
	"google.golang.org/protobuf/proto"
)

const testRoom uint64 = 7812345678901234567

func TestReadAccount(t *testing.T) {
	for _, input := range []string{"", "\n", "sessionid=x", "sessionid=\n", "ttwid=anonymous\n",
		"sessionid=bad\rheader\n", "sessionid=" + strings.Repeat("v", 16384) + "\n"} {
		if result, ok := readAccount(bufio.NewReaderSize(strings.NewReader(input), 16385)); ok || result != "" {
			t.Fatal("accepted invalid login input")
		}
	}
	header := "ttwid=mock; sessionid_ss=local-test"
	if result, ok := readAccount(bufio.NewReader(strings.NewReader(header + "\n"))); !ok || result != header {
		t.Fatal("missing private input")
	}
}

func TestReadOnlyAccountReadyAndMaskedGuest(t *testing.T) {
	var buf bytes.Buffer
	s := stream{room: "car_Test09", roomID: decimal(testRoom), out: json.NewEncoder(&buf), account: true}
	s.receive(packet(t, live.WebcastChatMessage, &d.Webcast_Im_ChatMessage{
		User: &d.Webcast_Data_User{Id: 111111, Nickname: "王***"}, Content: "看车"}))
	dec := json.NewDecoder(&buf)
	var start, comment record
	if dec.Decode(&start) != nil || !start.Account || start.Kind != "ready" || dec.Decode(&comment) != nil ||
		comment.Account || comment.Name != "王***" || comment.UID != "" || comment.MsgID == "" {
		t.Fatal("unexpected access indication or placeholder identity")
	}
}

func packet(t *testing.T, kind string, p proto.Message) *live.LiveMessage {
	t.Helper()
	b, e := proto.Marshal(p)
	if e != nil {
		t.Fatal(e)
	}
	return &live.LiveMessage{LiveID: "car_Test09", RoomID: decimal(testRoom),
		Raw: &d.Webcast_Im_Message{Method: kind, MsgId: testRoom + 1, Payload: b}}
}
func TestCommentFieldsAndFiltering(t *testing.T) {
	u := &d.Webcast_Data_User{Id: testRoom - 3, SecUid: "MS4wdemo", Nickname: "同名"}
	c := &d.Webcast_Im_ChatMessage{Common: &d.Webcast_Im_Common{MsgId: testRoom + 6, RoomId: testRoom},
		User: u, Content: "  宝马GT528 16年开了8万公里  ", EventTime: 1780000000}
	msg := packet(t, live.WebcastChatMessage, c)
	r, ok := decode(msg)
	if !ok || r.Type != "comment" || r.MsgID != "7812345678901234568" || r.UID != "7812345678901234564" ||
		r.Name != "同名" || r.Text != "宝马GT528 16年开了8万公里" || r.SecUID != "MS4wdemo" || r.Created != 1780000000 {
		t.Fatalf("wrong viewer fields %+v", r)
	}
	msg.Raw.MsgId = 0
	if r, ok := decode(msg); !ok || r.MsgID != decimal(testRoom+6) {
		t.Fatal("common ID lost")
	}
	checkBlocked := func() {
		if _, ok := decode(packet(t, live.WebcastChatMessage, c)); ok {
			t.Error("non-public or cross-room chat accepted")
		}
	}
	c.Common.RoomId++
	checkBlocked()
	c.Common.RoomId = testRoom
	c.VisibleToSender = true
	checkBlocked()
	c.VisibleToSender = false
	c.SendReview = true
	checkBlocked()
	c.SendReview = false
	c.Content = "  "
	checkBlocked()
	c.Content = "正常留言"
	c.User = nil
	checkBlocked()
	msg.Raw.Payload = []byte{0xff, 1}
	if _, ok := decode(msg); ok {
		t.Fatal("invalid payload accepted")
	}
}
func TestInteractions(t *testing.T) {
	u := &d.Webcast_Data_User{Id: 3, SecUid: "MS4wdemo", Nickname: "观众"}
	for _, tt := range []struct {
		method string
		body   proto.Message
		want   string
	}{
		{live.WebcastSocialMessage, &d.Webcast_Im_SocialMessage{User: u, Action: 1}, "follow"},
		{live.WebcastSocialMessage, &d.Webcast_Im_SocialMessage{User: u, Action: 3}, ""},
		{live.WebcastMemberMessage, &d.Webcast_Im_MemberMessage{User: u, Action: 1}, "join"},
		{live.WebcastMemberMessage, &d.Webcast_Im_MemberMessage{User: u, Action: 1, IsSetToAdmin: true}, ""},
		{live.WebcastGiftMessage, &d.Webcast_Im_GiftMessage{User: u, Gift: &d.Webcast_Data_GiftStruct{Name: "小心心"}, RepeatCount: 3}, "gift"},
		{live.WebcastControlMessage, &d.Webcast_Im_ControlMessage{Action: 1}, ""},
		{"Unrelated", &d.Webcast_Im_ChatMessage{User: u, Content: "私信"}, ""},
	} {
		r, ok := decode(packet(t, tt.method, tt.body))
		if ok != (tt.want != "") || r.Type != tt.want || r.UID != "" || r.SecUID != "" || r.Avatar != "" ||
			(tt.want == "gift" && (r.Gift != "小心心" || r.Count != 3)) {
			t.Errorf("unexpected %s event: %+v", tt.method, r)
		}
	}
}
func TestStreamReadyBeforeDataThenEnd(t *testing.T) {
	var buf bytes.Buffer
	s := stream{room: "car_Test09", roomID: decimal(testRoom), out: json.NewEncoder(&buf)}
	m := packet(t, live.WebcastChatMessage, &d.Webcast_Im_ChatMessage{User: &d.Webcast_Data_User{Nickname: "观众"}, Content: "问价"})
	swapped := *m
	swapped.RoomID = decimal(testRoom + 3)
	s.receive(&swapped)
	swapped.RoomID = m.RoomID
	swapped.LiveID = "other"
	s.receive(&swapped)
	if buf.Len() != 0 {
		t.Fatal("wrong room armed capture")
	}
	s.receive(m)
	s.state("ready")
	s.receive(packet(t, live.WebcastControlMessage, &d.Webcast_Im_ControlMessage{Action: 3}))
	s.receive(m)
	s.state("failed")
	rows := bytes.Split(bytes.TrimSpace(buf.Bytes()), []byte("\n"))
	if len(rows) != 3 {
		t.Fatalf("extra or missing rows %q", rows)
	}
	for i, want := range []string{"ready", "event", "ended"} {
		var r record
		if json.Unmarshal(rows[i], &r) != nil || r.Kind != want {
			t.Errorf("expected %s: %s", want, rows[i])
		}
	}
}
