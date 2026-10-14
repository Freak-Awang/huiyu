package com.im.server.service;

import com.im.common.entity.ImConversation;
import com.im.common.entity.ImConversationMember;
import com.im.common.exception.BusinessException;
import com.im.server.mapper.*;
import org.junit.jupiter.api.Test;
import static org.mockito.Mockito.*;
import static org.mockito.ArgumentMatchers.any;
import static org.assertj.core.api.Assertions.*;

class FileMetadataServiceTest {
    @Test
    void requiresExistingGroupAndCurrentMembershipIncludingForUploaderAndAdmin() {
        ConversationMapper conversations = mock(ConversationMapper.class);
        ConversationMemberMapper members = mock(ConversationMemberMapper.class);
        var service = new FileMetadataService(mock(FileMapper.class), members, mock(UserMapper.class), conversations);
        assertThatThrownBy(() -> service.assertGroupMember(10L, 20L)).isInstanceOf(BusinessException.class);
        ImConversation group = new ImConversation(); group.setType(1);
        when(conversations.selectById(20L)).thenReturn(group);
        assertThatThrownBy(() -> service.assertGroupMember(10L, 20L)).isInstanceOf(BusinessException.class);
        group.setType(2);
        assertThatThrownBy(() -> service.assertGroupMember(null, 20L)).isInstanceOf(BusinessException.class);
        assertThatThrownBy(() -> service.assertGroupMember(10L, 20L)).isInstanceOf(BusinessException.class).extracting("code").isEqualTo(403);
        when(members.selectOne(any())).thenReturn(new ImConversationMember());
        service.assertGroupMember(10L, 20L);
        // New members follow normal history policy: current membership suffices, regardless of join time.
        service.assertGroupMember(12L, 20L);
        when(conversations.selectById(20L)).thenReturn(null);
        assertThatThrownBy(() -> service.assertGroupMember(10L, 20L)).isInstanceOf(BusinessException.class);
    }
}
