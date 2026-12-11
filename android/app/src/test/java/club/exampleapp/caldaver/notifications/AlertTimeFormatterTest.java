package club.exampleapp.caldaver.notifications;

import static org.junit.Assert.assertArrayEquals;

import org.junit.Test;

public class AlertTimeFormatterTest {

    @Test
    public void splitFortyFiveMinutes() {
        assertArrayEquals(new int[] {0, 0, 45}, AlertTimeFormatter.split(45));
    }

    @Test
    public void splitFiftyNineMinutesStaysInMinutes() {
        assertArrayEquals(new int[] {0, 0, 59}, AlertTimeFormatter.split(59));
    }

    @Test
    public void splitSixtyMinutesRollsIntoHours() {
        assertArrayEquals(new int[] {0, 1, 0}, AlertTimeFormatter.split(60));
    }

    @Test
    public void splitOneTwentyFiveIsTwoHoursFiveMinutes() {
        assertArrayEquals(new int[] {0, 2, 5}, AlertTimeFormatter.split(125));
    }

    @Test
    public void splitLastMinuteBeforeADay() {
        assertArrayEquals(new int[] {0, 23, 59}, AlertTimeFormatter.split(1439));
    }

    @Test
    public void splitExactlyOneDay() {
        assertArrayEquals(new int[] {1, 0, 0}, AlertTimeFormatter.split(1440));
    }

    @Test
    public void splitThreeDays() {
        assertArrayEquals(new int[] {3, 0, 0}, AlertTimeFormatter.split(4320));
    }
}